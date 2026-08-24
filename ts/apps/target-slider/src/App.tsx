import type { Telemetry } from '@pie/core';
import { AgentPanel, type ChallengeInstance, GestureStats, useTargetBridge } from '@pie/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CHALLENGE_VERSION,
  DETECTOR_VERSION,
  type DetectorSample,
  type DetectorState,
  evaluate,
  IDLE_STATE,
  type SliderPayload,
} from './detector.js';

const HANDLE_INSET = 4;

/**
 * This challenge has no generated content (spec 03 §3.3).
 *
 * It still publishes an instance, because the harness now requires one and a
 * missing field is worse than an honest constant — but the seed says `fixed`
 * rather than echoing a URL parameter that drives nothing. A seed that
 * reproduces nothing is the one thing worse than no seed at all.
 */
const INSTANCE: ChallengeInstance = { family: 'slider', seed: 'fixed', difficulty: 'standard' };

/**
 * The slider challenge.
 *
 * The React state is the UI; `window.__pie_target` is the contract with
 * `LocalSliderAdapter` in @pie/lab. The adapter is deliberately unaware that
 * this is React at all — it asks for a verdict, a score and a reset, and that
 * is the whole surface.
 */
export function App(): JSX.Element {
  const trackRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLDivElement>(null);
  const eventsRef = useRef<DetectorSample[]>([]);
  const draggingRef = useRef(false);
  const grabDxRef = useRef(0);

  const [left, setLeft] = useState(HANDLE_INSET);
  const [state, setState] = useState<DetectorState>(IDLE_STATE);
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);
  /**
   * The finished gesture, for the stats panel.
   *
   * Separate from `eventsRef` because that ref is mutated during the drag and
   * cleared on the next pointerdown; React would not re-render from it, and by
   * the time you looked it would already belong to the following gesture.
   */
  const [lastGesture, setLastGesture] = useState<DetectorSample[]>([]);

  const maxX = useCallback(() => {
    const track = trackRef.current;
    const handle = handleRef.current;
    if (!track || !handle) return 0;
    return track.clientWidth - handle.offsetWidth - HANDLE_INSET;
  }, []);

  const reset = useCallback(() => {
    eventsRef.current = [];
    draggingRef.current = false;
    setLeft(HANDLE_INSET);
    setState(IDLE_STATE);
    setLastGesture([]);
    setTelemetry(null);
  }, []);

  /**
   * Coalesced events matter here as much as in the recorder: without them the
   * detector sees a frame-aligned decimation and its interval statistics
   * describe the compositor.
   */
  const record = useCallback((ev: PointerEvent | React.PointerEvent) => {
    const native = 'nativeEvent' in ev ? (ev.nativeEvent as PointerEvent) : ev;
    const list =
      typeof native.getCoalescedEvents === 'function' ? native.getCoalescedEvents() : null;
    if (list && list.length > 0) {
      for (const c of list) eventsRef.current.push({ x: c.clientX, y: c.clientY, t: c.timeStamp });
    } else {
      eventsRef.current.push({ x: native.clientX, y: native.clientY, t: native.timeStamp });
    }
  }, []);

  const onPointerDown = useCallback(
    (ev: React.PointerEvent<HTMLDivElement>) => {
      if (ev.button !== 0) return;
      const handle = handleRef.current;
      if (!handle) return;
      draggingRef.current = true;
      eventsRef.current = [];
      grabDxRef.current = ev.clientX - handle.getBoundingClientRect().left;
      handle.setPointerCapture?.(ev.pointerId);
      record(ev);
      setState(IDLE_STATE);
    },
    [record],
  );

  useEffect(() => {
    const onMove = (ev: PointerEvent) => {
      if (!draggingRef.current) return;
      record(ev);
      const track = trackRef.current;
      if (!track) return;
      const x = ev.clientX - track.getBoundingClientRect().left - grabDxRef.current;
      setLeft(Math.max(HANDLE_INSET, Math.min(maxX(), x)));
    };
    const onUp = (ev: PointerEvent) => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      record(ev);
      const handle = handleRef.current;
      const zone = 64;
      const reached = !!handle && handle.offsetLeft >= maxX() - zone;
      setState(evaluate(eventsRef.current, reached));
      setLastGesture(eventsRef.current.slice());
      // What the page observed, for the harness to persist (spec 04 §4.2). The
      // same inputs `evaluate` just scored, so a replay through `score()`
      // reproduces this attempt exactly.
      setTelemetry({
        family: INSTANCE.family,
        instance: INSTANCE,
        challengeVersion: CHALLENGE_VERSION,
        payload: { samples: eventsRef.current.slice(), reached } satisfies SliderPayload,
      });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [record, maxX]);

  // The adapter's contract, published by the one shared implementation so this
  // page cannot drift from the other ten in what `answered` means (§3.1).
  useTargetBridge({
    state: {
      verdict: state.verdict,
      score: state.score,
      features: state.features as unknown as Record<string, number> | null,
      answered: state.reached,
      solved: state.solved,
      flagged: state.flagged,
    },
    reset,
    version: DETECTOR_VERSION,
    instance: INSTANCE,
    telemetry,
    // The decision moves to the server, where the calibrated cut lives
    // (spec 04 §4). This page no longer carries a threshold of its own.
    verifyOnServer: true,
  });

  return (
    <main>
      <h1>Slider challenge</h1>
      <p className="sub">
        Local target for the PIE red-team lab. This is the detector you own — small and entirely
        readable, so the lab&rsquo;s findings are about behaviour rather than about an opaque
        third-party model.
      </p>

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
        <p style={{ margin: '16px 0 0' }}>
          Verdict: <strong className={state.verdict}>{state.verdict}</strong>
          &nbsp;&middot;&nbsp; bot score:{' '}
          <span className="mono">{state.score === null ? '—' : state.score.toFixed(3)}</span>
        </p>
        <div className="row" style={{ marginTop: 12 }}>
          <button onClick={reset}>Reset</button>
        </div>
      </div>

      <div className="card">
        <h2>Detector features</h2>
        <table>
          <thead>
            <tr>
              <th>feature</th>
              <th className="num">value</th>
              <th className="num">penalty</th>
            </tr>
          </thead>
          <tbody>
            {state.rules.length === 0 ? (
              <tr>
                {/*
                  Two very different situations produce an empty feature table,
                  and calling both "have another go" is how the interesting one
                  gets missed: the gesture may simply not have happened yet, or
                  it may have reached the zone and been too sparse to score.
                */}
                <td colSpan={3} className={state.reached ? 'bad' : 'note'}>
                  {state.reached
                    ? 'Reached the zone, but the drag carried too few pointer events for the ' +
                      'detector to extract any features — so it was never scored. Note the ' +
                      'consequence: the verdict is "undetermined" and nothing was flagged, ' +
                      'which is not the same as having looked human.'
                    : 'drag the handle into the green zone'}
                </td>
              </tr>
            ) : (
              state.rules.map((r) => (
                <tr key={r.name}>
                  <td>
                    {r.name}
                    <br />
                    <span className="note">{r.explain}</span>
                  </td>
                  <td className="num">{r.value.toFixed(4)}</td>
                  <td className={`num${r.penalty > 0.01 ? ' bad' : ''}`}>
                    {r.penalty > 0.01 ? `+${(r.weight * r.penalty).toFixed(2)}` : '0'}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        <p className="note" style={{ marginTop: 14 }}>
          Score is a weighted mean of per-feature penalties, in [0, 1]. A gesture scored on the
          server at this family&rsquo;s <em>calibrated</em> cut — a threshold measured against a
          reference population rather than picked by hand. Every feature is computed from the
          pointer events this page observed — nothing else.
        </p>
      </div>

      <GestureStats samples={lastGesture} what="drag" />
      <AgentPanel target="slider" />
    </main>
  );
}
