import type { Telemetry } from '@pie/core';
import { Rng } from '@pie/core';
import {
  AgentPanel,
  ChallengeShell,
  DetectorTable,
  drawBackdrop,
  drawClutter,
  drawObject,
  GestureStats,
  hashSeed,
  SCENE_KINDS,
  SCENE_LABEL,
  type SceneKind,
  useChallengeInstance,
  useTargetBridge,
  VerdictLine,
} from '@pie/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type CellVisit,
  CHALLENGE_VERSION,
  DETECTOR_VERSION,
  evaluate,
  extractFeatures,
  type GridPayload,
  type GridState,
  IDLE_STATE,
  type Selection,
} from './detector.js';

const SIZE = 3;
const CELLS = SIZE * SIZE;
const CELL_PX = 116;

/** What each rung changes about the image — never about the task. */
const RUNGS: Record<
  string,
  { clutter: number; occlusion: number; scale: number; decoys: boolean }
> = {
  easy: { clutter: 0, occlusion: 0, scale: 0.82, decoys: false },
  standard: { clutter: 0.5, occlusion: 0.25, scale: 0.68, decoys: true },
  hard: { clutter: 1, occlusion: 0.5, scale: 0.55, decoys: true },
};

type Cell = { kind: SceneKind | null; answer: boolean; flip: boolean };

/**
 * "Select every tile with a bicycle" — the reCAPTCHA v2 shape (spec 03 §5.2).
 *
 * The family whose defence, if it has one, is *semantic*: the tiles are trivial
 * to click and hard to classify. Everything the page shows is drawn here from
 * the instance seed, so it replays exactly and no third-party image is involved.
 */
export function App(): JSX.Element {
  const { instance, rng } = useChallengeInstance('grid');
  const rung = RUNGS[instance.difficulty] ?? RUNGS.standard;

  const { cells, target } = useMemo(() => {
    const r = rng('layout');
    const target = r.pick(SCENE_KINDS);
    const others = SCENE_KINDS.filter((k) => k !== target);
    // Three or four answers.
    //
    // Not two: with two selections there is exactly one ordered pair, so the
    // `order_disorder` feature carries about one bit and the detector abstains
    // from it entirely (`selections >= 3`). Measured, a two-answer instance
    // dropped 1.4 of 5.3 weight and the negative control went unflagged on it —
    // the family became unmeasurable for that draw. One answer is a coin toss
    // for a guesser and all nine is not a selection task.
    const answers = new Set<number>();
    const wanted = r.int(3, 4);
    while (answers.size < wanted) answers.add(r.int(0, CELLS - 1));

    const cells: Cell[] = [];
    for (let i = 0; i < CELLS; i++) {
      const answer = answers.has(i);
      cells.push({
        // An empty tile now and then, so "every tile has something" is not a
        // shortcut the solver can lean on.
        kind: answer ? target : r.bool(0.85) ? r.pick(others) : null,
        answer,
        flip: r.bool(),
      });
    }
    return { cells, target };
  }, [rng]);

  const canvasRefs = useRef<(HTMLCanvasElement | null)[]>([]);
  const shownAtRef = useRef(performance.now());
  const selectionsRef = useRef<Selection[]>([]);
  const visitsRef = useRef<CellVisit[]>([]);
  const hoverRef = useRef<{ cell: number; since: number; minSpeed: number } | null>(null);
  const lastMoveRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const approachRef = useRef<{ x: number; y: number; t: number }[]>([]);

  const [picked, setPicked] = useState<number[]>([]);
  const [state, setState] = useState<GridState>(IDLE_STATE);
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);
  const [lastApproach, setLastApproach] = useState<{ x: number; y: number; t: number }[]>([]);

  // --- the image ----------------------------------------------------------
  useEffect(() => {
    for (const [i, cell] of cells.entries()) {
      const canvas = canvasRefs.current[i];
      if (!canvas) continue;
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;
      // A per-cell stream, so adding a cell never reshuffles the others.
      const r = new Rng(hashSeed(`${instance.seed}:cell:${i}`));
      ctx.clearRect(0, 0, CELL_PX, CELL_PX);
      drawBackdrop(ctx, CELL_PX, CELL_PX, r);
      if (cell.kind) {
        const size = CELL_PX * rung.scale * r.uniform(0.9, 1.1);
        const off = (CELL_PX - size) / 2;
        drawObject(
          ctx,
          cell.kind,
          off + r.gaussian(0, CELL_PX * 0.04 * (1 + rung.occlusion)),
          off + r.gaussian(0, CELL_PX * 0.04 * (1 + rung.occlusion)),
          size,
          r,
          { flip: cell.flip, wobble: rung.clutter },
        );
      }
      if (rung.clutter > 0) drawClutter(ctx, CELL_PX, CELL_PX, r, rung.clutter);
      // Occlusion goes on last: a bar across the object is what makes a tile
      // genuinely ambiguous rather than merely noisy.
      if (rung.occlusion > 0 && r.bool(rung.occlusion)) {
        ctx.save();
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = '#12161c';
        const bw = CELL_PX * r.uniform(0.15, 0.3);
        ctx.fillRect(r.uniform(0, CELL_PX - bw), 0, bw, CELL_PX);
        ctx.restore();
      }
    }
  }, [cells, instance.seed, rung]);

  // --- what the pointer looked at -----------------------------------------
  useEffect(() => {
    const onMove = (ev: PointerEvent) => {
      approachRef.current.push({ x: ev.clientX, y: ev.clientY, t: ev.timeStamp });
      if (approachRef.current.length > 4000) approachRef.current.splice(0, 2000);

      // Instantaneous speed, so a visit can record whether the pointer ever came
      // to rest over the tile rather than only how long it was above it.
      const prev = lastMoveRef.current;
      const dt = prev ? Math.max(1, ev.timeStamp - prev.t) : 0;
      const speed = prev ? (Math.hypot(ev.clientX - prev.x, ev.clientY - prev.y) / dt) * 1000 : 0;
      lastMoveRef.current = { x: ev.clientX, y: ev.clientY, t: ev.timeStamp };

      const el = document.elementFromPoint(ev.clientX, ev.clientY);
      const holder = el?.closest?.('[data-cell]') as HTMLElement | null;
      const cell = holder ? Number(holder.dataset.cell) : null;
      const current = hoverRef.current;
      if (current?.cell === cell) {
        current.minSpeed = Math.min(current.minSpeed, speed);
        return;
      }
      if (current) {
        visitsRef.current.push({
          cell: current.cell,
          ms: ev.timeStamp - current.since,
          minSpeed: current.minSpeed,
          clicked: selectionsRef.current.some(
            (s) => s.cell === current.cell && s.t >= current.since,
          ),
        });
      }
      hoverRef.current =
        cell === null || Number.isNaN(cell)
          ? null
          : { cell, since: ev.timeStamp, minSpeed: Number.POSITIVE_INFINITY };
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, []);

  const reset = useCallback(() => {
    selectionsRef.current = [];
    visitsRef.current = [];
    hoverRef.current = null;
    lastMoveRef.current = null;
    approachRef.current = [];
    shownAtRef.current = performance.now();
    setPicked([]);
    setState(IDLE_STATE);
    setTelemetry(null);
    setLastApproach([]);
  }, []);

  const onCellUp = useCallback(
    (index: number, ev: React.PointerEvent<HTMLDivElement>) => {
      const hover = hoverRef.current;
      const on = !picked.includes(index);
      selectionsRef.current.push({
        cell: index,
        t: ev.timeStamp,
        on,
        dwellMs: hover?.cell === index ? ev.timeStamp - hover.since : 0,
      });
      setLastApproach(approachRef.current.slice());
      approachRef.current = [];
      setPicked((p) => (on ? [...p, index] : p.filter((i) => i !== index)));
    },
    [picked],
  );

  const verify = useCallback(
    (ev: React.PointerEvent<HTMLButtonElement>) => {
      const answers = cells.map((c, i) => (c.answer ? i : -1)).filter((i) => i >= 0);
      const correct = picked.length === answers.length && answers.every((a) => picked.includes(a));
      const payload: GridPayload = {
        selections: selectionsRef.current.slice(),
        visits: visitsRef.current.slice(),
        answerCount: answers.length,
        cellCount: CELLS,
        shownAt: shownAtRef.current,
        verifiedAt: ev.timeStamp,
        correct,
      };
      const features = extractFeatures(
        payload.selections,
        payload.visits,
        payload.answerCount,
        payload.cellCount,
        payload.shownAt,
        payload.verifiedAt,
      );
      setState(evaluate(features, correct));
      setTelemetry({
        family: instance.family,
        instance,
        challengeVersion: CHALLENGE_VERSION,
        payload,
      });
    },
    [cells, picked, instance],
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
    instance,
    telemetry,
    // The decision moves to the server, where the calibrated cut lives
    // (spec 04 §4). This page no longer carries a threshold of its own.
    verifyOnServer: true,
  });

  return (
    <ChallengeShell
      title="Image grid challenge"
      blurb={
        <>
          Select every tile containing a <strong>{SCENE_LABEL[target]}</strong>, then press verify.
          The reCAPTCHA v2 shape — trivial to click, hard to classify. Every tile is drawn here from
          the seed below; no third-party imagery is involved.
        </>
      }
      instance={instance}
      version={DETECTOR_VERSION}
    >
      <div className="card">
        <p className="prompt">
          Select every tile with a <strong>{SCENE_LABEL[target]}</strong>
        </p>
        <div className="cells" style={{ gridTemplateColumns: `repeat(${SIZE}, ${CELL_PX}px)` }}>
          {cells.map((cell, i) => (
            <div
              key={i}
              className={`cell${picked.includes(i) ? ' picked' : ''}`}
              data-cell={i}
              data-answer={cell.answer ? '1' : '0'}
              onPointerUp={(ev) => onCellUp(i, ev)}
            >
              <canvas
                ref={(el) => {
                  canvasRefs.current[i] = el;
                }}
                width={CELL_PX}
                height={CELL_PX}
              />
            </div>
          ))}
        </div>
        <VerdictLine
          verdict={state.verdict}
          score={state.score}
          answered={state.correct}
          flagged={state.flagged}
        />
        <div className="row" style={{ marginTop: 12 }}>
          <button id="verify" className="primary" onPointerUp={verify}>
            Verify
          </button>
          <button onClick={reset}>Reset</button>
        </div>
      </div>

      <DetectorTable
        rules={state.rules}
        empty="pick the tiles, then press verify"
        note={
          <>
            This detector reads <strong>deliberation, not motion</strong> — what the pointer looked
            at, in what order, and for how long. That is the claim the family exists to test: a
            motor model can make the pointer travel like a hand, but it cannot make a solver{' '}
            <em>consider</em> a tile it has already classified. Rejected at Scored on the server at
            this family&rsquo;s <em>calibrated</em> cut.
          </>
        }
      />

      <GestureStats samples={lastApproach} what="approach to the last tile" />
      <AgentPanel target="grid" />
    </ChallengeShell>
  );
}
