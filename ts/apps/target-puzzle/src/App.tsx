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
  useChallengeInstance,
  useTargetBridge,
  VerdictLine,
} from '@pie/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CHALLENGE_VERSION,
  DETECTOR_VERSION,
  evaluate,
  extractFeatures,
  IDLE_STATE,
  type PuzzlePayload,
  type PuzzleState,
  type Sample,
} from './detector.js';

const BOARD_W = 520;
const BOARD_H = 240;
const PIECE = 64;
const TRACK_H = 40;

/** Tolerance is the difficulty knob here: how exactly the piece must land. */
const RUNGS: Record<string, { tolerance: number; clutter: number }> = {
  easy: { tolerance: 10, clutter: 0 },
  standard: { tolerance: 5, clutter: 0.5 },
  hard: { tolerance: 2, clutter: 1 },
};

/**
 * The jigsaw slider — GeeTest / AWS WAF / Alibaba's shape (spec 03 §5.4).
 *
 * The most widely deployed modern CAPTCHA, and the one whose defence is
 * *motor*: finding the gap is easy, landing in it is the test. Which makes it
 * the family most likely to embarrass this repo's own engine, since PIE aims at
 * the coordinate it is given and lands there — with none of the corrective
 * dithering a hand produces.
 */
export function App(): JSX.Element {
  const { instance, rng } = useChallengeInstance('puzzle');
  const rung = RUNGS[instance.difficulty] ?? RUNGS.standard;

  const { notchX, notchY } = useMemo(() => {
    const r = rng('layout');
    return {
      // Never within a piece-width of either end: a gap at the extreme is
      // solvable by slamming the handle to the stop, which is not the task.
      notchX: Math.round(r.uniform(PIECE * 1.6, BOARD_W - PIECE * 1.8)),
      notchY: Math.round(r.uniform(30, BOARD_H - PIECE - 30)),
    };
  }, [rng]);

  const boardRef = useRef<HTMLCanvasElement>(null);
  const pieceRef = useRef<HTMLCanvasElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<Sample[]>([]);
  const draggingRef = useRef(false);
  const grabDxRef = useRef(0);
  const lastMoveRef = useRef(0);

  const [handleX, setHandleX] = useState(0);
  const [state, setState] = useState<PuzzleState>(IDLE_STATE);
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);
  const [lastGesture, setLastGesture] = useState<Sample[]>([]);

  // --- the image ----------------------------------------------------------
  useEffect(() => {
    const board = boardRef.current?.getContext('2d');
    const piece = pieceRef.current?.getContext('2d');
    if (!board || !piece) return;

    // Both canvases draw the SAME scene from the same seed; the piece just
    // draws it translated, so it carries the content that belongs in the hole.
    // That is what makes the alignment visual rather than a guess.
    const paint = (ctx: CanvasRenderingContext2D, dx: number, dy: number) => {
      const r = new Rng(hashSeed(`${instance.seed}:board`));
      ctx.save();
      ctx.translate(dx, dy);
      drawBackdrop(ctx, BOARD_W, BOARD_H, r);
      for (let i = 0; i < 5; i++) {
        drawObject(
          ctx,
          r.pick(SCENE_KINDS),
          r.uniform(0, BOARD_W - 90),
          r.uniform(0, BOARD_H - 90),
          r.uniform(70, 110),
          r,
          { flip: r.bool(), colour: `hsl(${r.int(0, 359)} 45% 62%)`, wobble: 0.4 },
        );
      }
      if (rung.clutter > 0) drawClutter(ctx, BOARD_W, BOARD_H, r, rung.clutter);
      ctx.restore();
    };

    board.clearRect(0, 0, BOARD_W, BOARD_H);
    paint(board, 0, 0);
    // Punch the hole.
    board.save();
    board.globalCompositeOperation = 'destination-out';
    roundRect(board, notchX, notchY, PIECE, PIECE);
    board.fill();
    board.restore();
    board.save();
    board.strokeStyle = 'rgba(255,255,255,0.35)';
    board.lineWidth = 2;
    roundRect(board, notchX, notchY, PIECE, PIECE);
    board.stroke();
    board.restore();

    piece.clearRect(0, 0, PIECE, PIECE);
    piece.save();
    roundRect(piece, 0, 0, PIECE, PIECE);
    piece.clip();
    paint(piece, -notchX, -notchY);
    piece.restore();
    piece.save();
    piece.strokeStyle = 'rgba(255,255,255,0.6)';
    piece.lineWidth = 2;
    roundRect(piece, 1, 1, PIECE - 2, PIECE - 2);
    piece.stroke();
    piece.restore();
  }, [instance.seed, notchX, notchY, rung]);

  const maxX = useCallback(() => BOARD_W - PIECE, []);

  const reset = useCallback(() => {
    dragRef.current = [];
    draggingRef.current = false;
    setHandleX(0);
    setState(IDLE_STATE);
    setLastGesture([]);
    setTelemetry(null);
  }, []);

  const record = useCallback((ev: PointerEvent | React.PointerEvent) => {
    const native = 'nativeEvent' in ev ? (ev.nativeEvent as PointerEvent) : ev;
    const list =
      typeof native.getCoalescedEvents === 'function' ? native.getCoalescedEvents() : null;
    if (list && list.length > 0) {
      for (const c of list) dragRef.current.push({ x: c.clientX, y: c.clientY, t: c.timeStamp });
    } else {
      dragRef.current.push({ x: native.clientX, y: native.clientY, t: native.timeStamp });
    }
    lastMoveRef.current = native.timeStamp;
  }, []);

  const onPointerDown = useCallback(
    (ev: React.PointerEvent<HTMLDivElement>) => {
      if (ev.button !== 0) return;
      const handle = handleRef.current;
      if (!handle) return;
      draggingRef.current = true;
      dragRef.current = [];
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
      setHandleX(Math.max(0, Math.min(maxX(), x)));
    };
    const onUp = (ev: PointerEvent) => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      // Read the last MOVE's timestamp before recording the release.
      //
      // `record` stamps `lastMoveRef` from whatever event it is handed, so
      // measuring the gap after recording the pointerup measures that event
      // against itself: the feature was zero by construction, for every arm and
      // for a hand alike. Measured on the live page, the real gaps are 121 ms
      // for a PIE drag and 92 ms for the fixed-delay control — a separation the
      // detector was throwing away while still charging both the full penalty.
      const lastMoveAt = lastMoveRef.current;
      record(ev);
      const track = trackRef.current;
      const handle = handleRef.current;
      if (!track || !handle) return;
      const finalX = handle.getBoundingClientRect().left - track.getBoundingClientRect().left;
      const error = finalX - notchX;
      // The gap between the last movement and the release: a hand pauses to
      // check, a driver releases in the same instant it stops.
      const releaseGap = ev.timeStamp - lastMoveAt;
      const payload: PuzzlePayload = {
        drag: dragRef.current.slice(),
        finalErrorPx: error,
        releaseGapMs: releaseGap,
        correct: Math.abs(error) <= rung.tolerance,
      };
      const features = extractFeatures(payload.drag, payload.finalErrorPx, payload.releaseGapMs);
      setState(evaluate(features, payload.correct));
      setLastGesture(dragRef.current.slice());
      setTelemetry({
        family: instance.family,
        instance,
        challengeVersion: CHALLENGE_VERSION,
        payload,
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
  }, [record, maxX, notchX, rung, instance]);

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
      title="Puzzle-piece challenge"
      blurb={
        <>
          Slide the piece until it fills the gap, within <strong>±{rung.tolerance}&nbsp;px</strong>.
          The shape GeeTest, AWS WAF and Alibaba deploy — finding the gap is easy, landing in it is
          the test.
        </>
      }
      instance={instance}
      version={DETECTOR_VERSION}
    >
      <div className="card">
        <div id="board" style={{ width: BOARD_W, height: BOARD_H }}>
          <canvas ref={boardRef} width={BOARD_W} height={BOARD_H} />
          <canvas
            ref={pieceRef}
            width={PIECE}
            height={PIECE}
            className="piece"
            style={{ left: handleX, top: notchY }}
          />
        </div>
        <div
          id="piece-track"
          ref={trackRef}
          data-notch-x={notchX}
          style={{ width: BOARD_W, height: TRACK_H }}
        >
          <div
            id="piece-handle"
            ref={handleRef}
            style={{ left: `${handleX}px`, width: PIECE }}
            onPointerDown={onPointerDown}
          >
            &#8942;
          </div>
        </div>
        <VerdictLine
          verdict={state.verdict}
          score={state.score}
          answered={state.correct}
          flagged={state.flagged}
        />
        <div className="row" style={{ marginTop: 12 }}>
          <button onClick={reset}>Reset</button>
        </div>
      </div>

      <DetectorTable
        rules={state.rules}
        empty="drag the piece into the gap"
        note={
          <>
            This detector reads the <strong>endgame</strong>, not the journey — the slider challenge
            already measures the path. The feature to watch is <code>final_error_px</code>: a hand
            asked for ±{rung.tolerance}&nbsp;px scatters inside that window, and landing on exactly
            zero is the tell. Rejected at Scored on the server at this family&rsquo;s{' '}
            <em>calibrated</em> cut.
          </>
        }
      />

      <GestureStats samples={lastGesture} what="drag" />
      <AgentPanel target="puzzle" />
    </ChallengeShell>
  );
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const r = 10;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
