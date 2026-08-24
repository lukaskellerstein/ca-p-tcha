import type { Telemetry } from '@pie/core';
import { AgentPanel, type ChallengeInstance, GestureStats, useTargetBridge } from '@pie/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CHALLENGE_VERSION,
  type Click,
  DETECTOR_VERSION,
  evaluate,
  IDLE_STATE,
  type TileState,
  type TilesPayload,
} from './detector.js';

/** Which tiles are the answer. Fixed so a trial is reproducible. */
const ANSWER = [1, 5, 6];

/**
 * Fixed content, honestly labelled (spec 03 §3.3).
 *
 * The newer families draw their content from the URL seed. This one predates
 * that and its answer set is a constant, so it says `fixed` rather than echoing
 * a seed it does not use. Changing it to a seeded answer set would move the tile
 * positions, and with them the travel distances its detector keys on — a
 * different measurement wearing the name of the one in the README.
 */
const INSTANCE: ChallengeInstance = { family: 'tiles', seed: 'fixed', difficulty: 'standard' };
const GLYPHS = ['◆', '●', '▲', '■', '◆', '●', '▲', '■', '◆'];

/**
 * A click-the-tiles challenge.
 *
 * Deliberately a different *shape* of target from the slider: several clicks in
 * sequence rather than one drag. It exists to keep the harness honest — if the
 * lab had baked in "a challenge is one drag on a #handle", this page is where
 * that shows up.
 *
 * The bridge it publishes is the same `window.__pie_target` contract the slider
 * uses, because that contract is the whole adapter surface.
 */
export function App(): JSX.Element {
  const gridRef = useRef<HTMLDivElement>(null);
  const clicksRef = useRef<Click[]>([]);
  const travelRef = useRef<{ x: number; y: number; t: number }[]>([]);
  const downRef = useRef<{ t: number } | null>(null);

  const [picked, setPicked] = useState<number[]>([]);
  const [state, setState] = useState<TileState>(IDLE_STATE);
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);
  /**
   * The approach to the most recent tile, for the stats panel.
   *
   * For this challenge the gesture worth describing is the travel *between*
   * clicks, not the click itself: a click is one point, and it is the move onto
   * the tile that carries the velocity profile a detector can reason about.
   */
  const [lastApproach, setLastApproach] = useState<{ x: number; y: number; t: number }[]>([]);

  const reset = useCallback(() => {
    clicksRef.current = [];
    travelRef.current = [];
    downRef.current = null;
    setPicked([]);
    setState(IDLE_STATE);
    setLastApproach([]);
    setTelemetry(null);
  }, []);

  // Pointer motion between clicks is the signal this detector cares about most,
  // so it is recorded continuously rather than only during a gesture.
  useEffect(() => {
    const onMove = (ev: PointerEvent) => {
      const list = typeof ev.getCoalescedEvents === 'function' ? ev.getCoalescedEvents() : null;
      if (list && list.length > 0) {
        for (const c of list)
          travelRef.current.push({ x: c.clientX, y: c.clientY, t: c.timeStamp });
      } else {
        travelRef.current.push({ x: ev.clientX, y: ev.clientY, t: ev.timeStamp });
      }
      if (travelRef.current.length > 4000) travelRef.current.splice(0, 2000);
    };
    const onDown = (ev: PointerEvent) => {
      downRef.current = { t: ev.timeStamp };
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerdown', onDown, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', onDown);
    };
  }, []);

  const onTileUp = useCallback(
    (index: number, ev: React.PointerEvent<HTMLDivElement>) => {
      const el = ev.currentTarget;
      const box = el.getBoundingClientRect();
      const travel = travelRef.current;
      travelRef.current = [];

      const click: Click = {
        x: ev.clientX,
        y: ev.clientY,
        t: ev.timeStamp,
        offx: (ev.clientX - (box.left + box.width / 2)) / box.width,
        offy: (ev.clientY - (box.top + box.height / 2)) / box.height,
        travel,
        hold_ms: downRef.current ? ev.timeStamp - downRef.current.t : 0,
      };
      clicksRef.current.push(click);
      setLastApproach(travel);

      const next = [...picked, index];
      setPicked(next);

      if (next.length >= ANSWER.length) {
        const correct = next.length === ANSWER.length && ANSWER.every((a, i) => next[i] === a);
        setState(evaluate(clicksRef.current, correct));
        setTelemetry({
          family: INSTANCE.family,
          instance: INSTANCE,
          challengeVersion: CHALLENGE_VERSION,
          payload: { clicks: clicksRef.current.slice(), correct } satisfies TilesPayload,
        });
      }
    },
    [picked],
  );

  useTargetBridge({
    state: {
      verdict: state.verdict,
      score: state.score,
      features: state.features as unknown as Record<string, number> | null,
      solved: state.solved,
      answered: state.correct,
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
      <h1>Tile challenge</h1>
      <p className="sub">
        Click the three dashed tiles, in order. A second local target for the PIE lab — a sequence
        of clicks rather than a drag, so the harness has to prove it never assumed a challenge is
        one drag on a handle.
      </p>

      <div className="card">
        <div className="grid" ref={gridRef}>
          {GLYPHS.map((g, i) => (
            <div
              key={i}
              className={`tile${ANSWER.includes(i) ? ' wanted' : ''}${picked.includes(i) ? ' picked' : ''}`}
              data-tile={i}
              data-answer={ANSWER.includes(i) ? '1' : '0'}
              onPointerUp={(ev) => onTileUp(i, ev)}
            >
              {g}
            </div>
          ))}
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
                <td colSpan={3} className="note">
                  click the three dashed tiles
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
                  <td className="num">{r.value.toFixed(3)}</td>
                  <td className={`num${r.penalty > 0.01 ? ' bad' : ''}`}>
                    {r.penalty > 0.01 ? `+${(r.weight * r.penalty).toFixed(2)}` : '0'}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        <p className="note" style={{ marginTop: 14 }}>
          Different challenge, different tells: there is no drag path here, so this detector keys on
          the rhythm between clicks, where inside each tile they land, and how the pointer travelled
          in between. Rejected at Scored on the server at this family&rsquo;s <em>calibrated</em>{' '}
          cut.
        </p>
      </div>

      <GestureStats samples={lastApproach} what="click approach" />
      <AgentPanel target="tiles" />
    </main>
  );
}
