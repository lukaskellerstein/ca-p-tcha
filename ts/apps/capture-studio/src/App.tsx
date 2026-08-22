import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  analyze,
  MIN_TRACES,
  RECOMMENDED_TRACES,
  recorderMain,
  type GestureKind,
  type RawTrace,
} from '@pie/core';
import type { RawTypingTrace } from '@pie/core';
import { LinePlot } from '@pie/ui';
import { ClickSurface } from './ClickSurface.js';
import { DragSurface } from './DragSurface.js';
import { TypingSurface } from './TypingSurface.js';

/**
 * One capture mode per gesture — and therefore one per challenge shape.
 *
 * This is not presentation. `fitProfile` refuses a set of traces that mixes
 * gesture kinds, because a profile *is* a distribution over one kind of
 * movement: the ballistic pull of a slider and the approach-and-press onto a
 * small tile have different velocity profiles, different correction structure
 * and different durations. Keeping the traces in separate buckets is what makes
 * "capture for the tiles challenge" a coherent thing to do rather than a way to
 * poison a drag profile.
 */
/**
 * Typing is a capture mode but not a `GestureKind` (spec 03 §4.1): a keystroke
 * has no path, so it produces a different trace type and fits a different
 * profile. Keeping it out of `GestureKind` is what stops a typing profile from
 * carrying an empty geometry block.
 */
type CaptureKind = GestureKind | 'type';

type Mode = {
  gesture: CaptureKind;
  /** The challenge this profile is for, as it appears at :4700. */
  challenge: string;
  label: string;
  instruction: string;
};

const MODES: Mode[] = [
  {
    gesture: 'drag',
    challenge: 'Slider',
    label: 'Slider — drag',
    instruction:
      'Drag the handle from the left edge into the green zone, the way you normally would.',
  },
  {
    gesture: 'click',
    challenge: 'Tiles',
    label: 'Tiles — click',
    instruction:
      'Click the highlighted tile. A new one lights up each time — move and click at your ' +
      'natural pace; the approach is what is being recorded.',
  },
  {
    gesture: 'type',
    challenge: 'Text, quiz, honeypot and audio',
    label: 'Text — typing',
    instruction:
      'Type each prompt exactly and press Enter. Type as you normally would, mistakes and ' +
      'all — the corrections are part of the signal.',
  },
];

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

/** `?gesture=click` deep-links the mode, so a challenge page can point straight at it. */
function initialGesture(): CaptureKind {
  const q = new URLSearchParams(window.location.search).get('gesture');
  return MODES.some((m) => m.gesture === q) ? (q as CaptureKind) : 'drag';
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
  const [ready, setReady] = useState(false);
  const [gesture, setGesture] = useState<CaptureKind>(initialGesture);
  /** Traces per gesture. Switching modes must never pool two kinds together. */
  const [byGesture, setByGesture] = useState<Partial<Record<GestureKind, RawTrace[]>>>({});
  /**
   * Typing traces live in their own bucket, not in `byGesture`.
   *
   * Not tidiness: they are a different type with different fields, and the two
   * fitters consume them separately. A single map would have to be typed loosely
   * enough to let a pointer trace reach the typing fitter.
   */
  const [typingTraces, setTypingTraces] = useState<RawTypingTrace[]>([]);
  const [message, setMessage] = useState<{ text: string; kind: 'ok' | 'bad' | 'note' } | null>(
    null,
  );

  useEffect(() => {
    recorderMain();
    setReady(typeof window.__pie_recorder?.start === 'function');
  }, []);

  const mode = MODES.find((m) => m.gesture === gesture) ?? MODES[0];
  const typing = gesture === 'type';
  const traces = useMemo(
    () => (typing ? [] : (byGesture[gesture as GestureKind] ?? [])),
    [byGesture, gesture, typing],
  );
  const count = typing ? typingTraces.length : traces.length;

  const onTrace = useCallback(
    (trace: RawTrace) => {
      setMessage(null);
      setByGesture((prev) => ({ ...prev, [trace.meta.gesture]: [...(prev[trace.meta.gesture] ?? []), trace] }));
    },
    [],
  );

  const onReject = useCallback((reason: string) => {
    setMessage({ text: reason, kind: 'bad' });
  }, []);

  const last = useMemo(
    () => (traces.length ? summarise(traces[traces.length - 1]) : null),
    [traces],
  );

  const frameLimitedCount = useMemo(
    () => traces.filter((t) => summarise(t).frameLimited).length,
    [traces],
  );

  const exportTraces = useCallback(() => {
    const payload = typing ? typingTraces : traces;
    const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    // The gesture is in the filename because it is the one thing that decides
    // whether two files may be fitted together.
    a.download = `capture-${gesture}-${Date.now()}.traces.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [traces, typingTraces, typing, gesture]);

  const enough = count >= MIN_TRACES;

  return (
    <main>
      <h1>Capture</h1>

      <div className="row modes">
        {MODES.map((m) => {
          const n =
            m.gesture === 'type'
              ? typingTraces.length
              : (byGesture[m.gesture as GestureKind] ?? []).length;
          return (
            <button
              key={m.gesture}
              className={m.gesture === gesture ? 'primary' : ''}
              onClick={() => {
                setGesture(m.gesture);
                setMessage(null);
              }}
            >
              {m.label}
              {n > 0 && <span className="badge">{n}</span>}
            </button>
          );
        })}
      </div>

      <p className="sub">
        {mode.instruction} Repeat until you have at least {MIN_TRACES} traces —{' '}
        {RECOMMENDED_TRACES} or more makes the fitted sigma mean something. Then export and
        either drop the file into <code>data/raw/</code> or load it straight into the{' '}
        <a href="/explorer/">profile explorer</a>.
      </p>

      <p className="note">
        This records the <code>{mode.gesture}</code> gesture, which is what the{' '}
        <strong>{mode.challenge}</strong> challenge needs. A profile covers exactly one
        gesture kind, so these two sets are kept apart and exported separately.
      </p>

      {!ready && (
        <div className="banner">
          The recorder did not install. Nothing captured here would be trustworthy.
        </div>
      )}

      <div className="card">
        {gesture === 'drag' && <DragSurface onTrace={onTrace} onReject={onReject} />}
        {gesture === 'click' && <ClickSurface onTrace={onTrace} onReject={onReject} />}
        {typing && (
          <TypingSurface
            traces={typingTraces}
            onReject={onReject}
            onTrace={(t) => {
              setMessage(null);
              setTypingTraces((prev) => [...prev, t]);
            }}
          />
        )}
        <progress max={RECOMMENDED_TRACES} value={Math.min(RECOMMENDED_TRACES, count)} />
        <div className="row">
          <span className="mono">
            <strong>{count}</strong> {mode.gesture} traces
          </span>
          {message ? (
            <span className={message.kind}>{message.text}</span>
          ) : count < MIN_TRACES ? (
            <span className="note">need at least {MIN_TRACES} to fit a profile</span>
          ) : count < RECOMMENDED_TRACES ? (
            <span className="ok">
              enough to fit <span className="note">— {RECOMMENDED_TRACES}+ recommended</span>
            </span>
          ) : (
            <span className="ok">good sample size</span>
          )}
        </div>
        <div className="row" style={{ marginTop: 14 }}>
          <button className="primary" disabled={!enough} onClick={exportTraces}>
            Export {mode.gesture} JSON
          </button>
          <button
            disabled={!count}
            onClick={() => {
              if (typing) setTypingTraces((prev) => prev.slice(0, -1));
              else
                setByGesture((prev) => ({
                  ...prev,
                  [gesture]: (prev[gesture as GestureKind] ?? []).slice(0, -1),
                }));
            }}
          >
            Undo last
          </button>
          <button
            onClick={() => {
              if (count && !confirm(`Discard all ${count} ${gesture} traces?`)) return;
              if (typing) setTypingTraces([]);
              else setByGesture((prev) => ({ ...prev, [gesture]: [] }));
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
        Captured pointer motion is biometric data (§0), and{' '}
        <strong>keystroke dynamics more so</strong> — typing rhythm identifies people at least
        as well as a mouse path does (spec 03 §0). Both stay on this machine: the export is a
        local file download and nothing is sent anywhere. <code>data/raw/</code> is gitignored,
        and only the fitted aggregate profile is ever committed.
      </p>
    </main>
  );
}
