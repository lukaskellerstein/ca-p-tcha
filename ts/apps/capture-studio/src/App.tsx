import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  analyze,
  MIN_TRACES,
  RECOMMENDED_TRACES,
  recorderMain,
  type RawTrace,
} from '@pie/core';
import { LinePlot } from './LinePlot.js';

const HANDLE_INSET = 5;
const ZONE_W = 70;

type TraceStats = {
  samples: number;
  duration_ms: number;
  median_interval_ms: number;
  peak_velocity_px_s: number;
  frameLimited: boolean;
  coalesced: boolean;
  device: string;
  speed: { x: number; y: number }[];
};

function summarise(trace: RawTrace): TraceStats {
  const k = analyze(trace.samples);
  const gaps: number[] = [];
  for (let i = 1; i < trace.samples.length; i++) {
    gaps.push(trace.samples[i].t - trace.samples[i - 1].t);
  }
  gaps.sort((a, b) => a - b);
  const median = gaps.length ? gaps[Math.floor(gaps.length / 2)] : NaN;

  const speed: { x: number; y: number }[] = [];
  const span = Math.max(1e-9, k.t[k.win.hi] - k.t[k.win.lo]);
  for (let i = k.win.lo; i <= k.win.hi; i++) {
    speed.push({ x: (k.t[i] - k.t[k.win.lo]) / span, y: k.v[i] });
  }

  return {
    samples: trace.samples.length,
    duration_ms: k.scalars.duration_ms,
    median_interval_ms: median,
    peak_velocity_px_s: k.scalars.peak_velocity_px_s,
    frameLimited: median >= 12,
    coalesced: trace.meta.coalesced_events_used,
    device: trace.meta.device_hint,
    speed,
  };
}

/**
 * Capture studio.
 *
 * The recording itself goes through `recorderMain` from @pie/core — the exact
 * same function the lab injects into a target page. Re-implementing the event
 * handling in React would give this app its own subtly different capture
 * semantics, and the profile fitted here would describe a recorder that exists
 * nowhere else (§2: capture and validation must use bit-identical code).
 *
 * What React adds is the part the old page could not do: live analysis of each
 * trace through the real Phase 1 analyser, so a bad capture is visible
 * immediately rather than at fitting time.
 */
export function App(): JSX.Element {
  const trackRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const grabDxRef = useRef(0);

  const [ready, setReady] = useState(false);
  const [left, setLeft] = useState(HANDLE_INSET);
  const [traces, setTraces] = useState<RawTrace[]>([]);
  const [message, setMessage] = useState<{ text: string; kind: 'ok' | 'bad' | 'note' } | null>(null);

  useEffect(() => {
    recorderMain();
    setReady(typeof window.__pie_recorder?.start === 'function');
  }, []);

  const maxX = useCallback(() => {
    const track = trackRef.current;
    const handle = handleRef.current;
    if (!track || !handle) return 0;
    return track.clientWidth - handle.offsetWidth - HANDLE_INSET;
  }, []);

  const onPointerDown = useCallback((ev: React.PointerEvent<HTMLDivElement>) => {
    if (ev.button !== 0) return;
    const handle = handleRef.current;
    if (!handle) return;
    draggingRef.current = true;
    grabDxRef.current = ev.clientX - handle.getBoundingClientRect().left;
    handle.setPointerCapture?.(ev.pointerId);
    window.__pie_recorder?.start({ gesture: 'drag' });
  }, []);

  useEffect(() => {
    const onMove = (ev: PointerEvent) => {
      if (!draggingRef.current) return;
      const track = trackRef.current;
      if (!track) return;
      const x = ev.clientX - track.getBoundingClientRect().left - grabDxRef.current;
      setLeft(Math.max(HANDLE_INSET, Math.min(maxX(), x)));
    };
    const onUp = () => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      const trace = window.__pie_recorder?.stop();
      const handle = handleRef.current;
      const reached = !!handle && handle.offsetLeft >= maxX() - ZONE_W;
      setLeft(HANDLE_INSET);
      if (!trace) return;
      if (!reached) {
        setMessage({ text: 'discarded: did not reach the zone', kind: 'bad' });
        return;
      }
      if (trace.samples.length < 12) {
        setMessage({
          text: `discarded: only ${trace.samples.length} samples`,
          kind: 'bad',
        });
        return;
      }
      setMessage(null);
      setTraces((t) => [...t, trace]);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [maxX]);

  const last = useMemo(
    () => (traces.length ? summarise(traces[traces.length - 1]) : null),
    [traces],
  );

  const frameLimitedCount = useMemo(
    () => traces.filter((t) => summarise(t).frameLimited).length,
    [traces],
  );

  const exportTraces = useCallback(() => {
    const blob = new Blob([JSON.stringify(traces)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `capture-${Date.now()}.traces.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [traces]);

  const enough = traces.length >= MIN_TRACES;

  return (
    <main>
      <h1>Capture</h1>
      <p className="sub">
        Drag the handle from the left edge into the green zone, the way you normally
        would. Repeat until you have at least {MIN_TRACES} traces —{' '}
        {RECOMMENDED_TRACES} or more makes the fitted sigma mean something. Then
        export and drop the file into <code>data/raw/</code>.
      </p>

      {!ready && (
        <div className="banner">
          The recorder did not install. Nothing captured here would be trustworthy.
        </div>
      )}

      <div className="card">
        <div ref={trackRef} id="track">
          <div id="zone" />
          <div
            ref={handleRef}
            id="handle"
            style={{ left: `${left}px` }}
            onPointerDown={onPointerDown}
          >
            &rsaquo;
          </div>
        </div>
        <progress max={RECOMMENDED_TRACES} value={Math.min(RECOMMENDED_TRACES, traces.length)} />
        <div className="row">
          <span className="mono">
            <strong>{traces.length}</strong> traces
          </span>
          {message ? (
            <span className={message.kind}>{message.text}</span>
          ) : traces.length < MIN_TRACES ? (
            <span className="note">need at least {MIN_TRACES} to fit a profile</span>
          ) : traces.length < RECOMMENDED_TRACES ? (
            <span className="ok">
              enough to fit <span className="note">— {RECOMMENDED_TRACES}+ recommended</span>
            </span>
          ) : (
            <span className="ok">good sample size</span>
          )}
        </div>
        <div className="row" style={{ marginTop: 14 }}>
          <button className="primary" disabled={!enough} onClick={exportTraces}>
            Export JSON
          </button>
          <button disabled={!traces.length} onClick={() => setTraces((t) => t.slice(0, -1))}>
            Undo last
          </button>
          <button
            onClick={() => {
              if (traces.length && !confirm(`Discard all ${traces.length} captured traces?`)) return;
              setTraces([]);
              setMessage(null);
            }}
          >
            Clear all
          </button>
        </div>
      </div>

      {frameLimitedCount > 0 && (
        <div className="banner">
          {frameLimitedCount} of {traces.length} traces look <strong>frame-limited</strong> (median
          interval ≥ 12 ms). A capture at ~16.7 ms describes the compositor, not your
          hand — check that <code>getCoalescedEvents()</code> is available.
        </div>
      )}

      <div className="grid2">
        <div className="card">
          <h2>Last trace</h2>
          {!last ? (
            <p className="note">nothing captured yet</p>
          ) : (
            <table>
              <tbody>
                <tr>
                  <td>samples</td>
                  <td className="num">{last.samples}</td>
                </tr>
                <tr>
                  <td>duration</td>
                  <td className="num">{last.duration_ms.toFixed(0)} ms</td>
                </tr>
                <tr>
                  <td>peak velocity</td>
                  <td className="num">{last.peak_velocity_px_s.toFixed(0)} px/s</td>
                </tr>
                <tr>
                  <td>median interval</td>
                  <td className={`num ${last.frameLimited ? 'bad' : 'ok'}`}>
                    {last.median_interval_ms.toFixed(1)} ms
                  </td>
                </tr>
                <tr>
                  <td>coalesced events</td>
                  <td className={`num ${last.coalesced ? 'ok' : 'warn'}`}>
                    {String(last.coalesced)}
                  </td>
                </tr>
                <tr>
                  <td>device hint</td>
                  <td className="num">{last.device}</td>
                </tr>
              </tbody>
            </table>
          )}
        </div>

        <div className="card">
          <h2>Speed profile</h2>
          {!last ? (
            <p className="note">
              analysed live with the Phase 1 analyser, the same one the fitter uses
            </p>
          ) : (
            <LinePlot
              series={[{ key: 'accent', points: last.speed }]}
              xLabel="normalised time"
              yLabel="speed (px/s)"
              xRange={[0, 1]}
              height={210}
            />
          )}
        </div>
      </div>

      <p className="note" style={{ marginTop: 8 }}>
        Captured pointer motion is biometric data (§0). It stays on this machine: the
        export is a local file download and nothing is sent anywhere.{' '}
        <code>data/raw/</code> is gitignored.
      </p>
    </main>
  );
}
