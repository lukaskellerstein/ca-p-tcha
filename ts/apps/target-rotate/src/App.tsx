import type { Telemetry } from '@pie/core';
import { Rng } from '@pie/core';
import {
  AgentPanel,
  ChallengeShell,
  DetectorTable,
  drawBackdrop,
  drawClutter,
  drawObject,
  SCENE_KINDS,
  type SceneKind,
  useChallengeInstance,
  useTargetBridge,
  VerdictLine,
} from '@pie/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type AngleSample,
  CHALLENGE_VERSION,
  DETECTOR_VERSION,
  evaluate,
  extractFeatures,
  IDLE_STATE,
  type RotatePayload,
  type RotateState,
} from './detector.js';

const DIAL = 240;
const KNOB = 34;
const RADIUS = DIAL / 2 - KNOB / 2 - 6;

const RUNGS: Record<string, { tolerance: number; clutter: number }> = {
  easy: { tolerance: 15, clutter: 0 },
  standard: { tolerance: 8, clutter: 0.5 },
  hard: { tolerance: 4, clutter: 1 },
};

/**
 * Turn the scene upright — the Arkose/Baidu shape (spec 03 §5.5).
 *
 * The only family whose gesture is an **arc**, which is why it is also the test
 * of §4.2's curvature-constrained path. Before that landed, PIE drew a Bezier
 * between the knob's start and end positions and cut straight across the middle
 * of the dial — physically impossible for a hand on a knob, and caught by this
 * page's `radial_deviation` feature.
 */
export function App(): JSX.Element {
  const { instance, rng } = useChallengeInstance('rotate');
  const rung = RUNGS[instance.difficulty] ?? RUNGS.standard;

  /** How far the scene starts from upright, degrees. */
  const offset = useMemo(() => {
    const r = rng('angle');
    // Never near upright to begin with, or there is nothing to do; never near
    // 180°, where "upright" is ambiguous for a symmetric scene.
    const magnitude = r.uniform(40, 150);
    return Math.round((r.bool() ? magnitude : -magnitude) * 10) / 10;
  }, [rng]);

  const sceneRef = useRef<HTMLCanvasElement>(null);
  const dialRef = useRef<HTMLDivElement>(null);
  const samplesRef = useRef<AngleSample[]>([]);
  const draggingRef = useRef(false);
  const unwrapRef = useRef<{ last: number; turns: number } | null>(null);
  const lastMoveRef = useRef(0);

  /** Current rotation of the scene, degrees from upright. */
  const [angle, setAngle] = useState(offset);
  const [knobAngle, setKnobAngle] = useState(-Math.PI / 2);
  const [state, setState] = useState<RotateState>(IDLE_STATE);
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);

  useEffect(() => {
    setAngle(offset);
    setKnobAngle(-Math.PI / 2);
  }, [offset]);

  useEffect(() => {
    const ctx = sceneRef.current?.getContext('2d');
    if (!ctx) return;
    const r = new Rng(instance.seed.padStart(8, '0'));
    ctx.clearRect(0, 0, DIAL, DIAL);
    drawBackdrop(ctx, DIAL, DIAL, r);
    // An asymmetric scene: a symmetric one has no single upright, and the
    // challenge would be unanswerable rather than hard.
    const kinds: SceneKind[] = [r.pick(SCENE_KINDS), r.pick(SCENE_KINDS)];
    drawObject(ctx, kinds[0], DIAL / 2 - 55, 24, 110, r, { wobble: 0.3 });
    drawObject(ctx, kinds[1], DIAL / 2 - 35, DIAL - 96, 70, r, {
      colour: `hsl(${r.int(0, 359)} 50% 65%)`,
      wobble: 0.3,
    });
    // A ground line, so "upright" is unambiguous even to someone who does not
    // recognise the objects.
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(20, DIAL - 26);
    ctx.lineTo(DIAL - 20, DIAL - 26);
    ctx.stroke();
    if (rung.clutter > 0) drawClutter(ctx, DIAL, DIAL, r, rung.clutter);
  }, [instance.seed, rung]);

  const reset = useCallback(() => {
    samplesRef.current = [];
    draggingRef.current = false;
    unwrapRef.current = null;
    setAngle(offset);
    setKnobAngle(-Math.PI / 2);
    setState(IDLE_STATE);
    setTelemetry(null);
  }, [offset]);

  const record = useCallback((ev: PointerEvent | React.PointerEvent) => {
    const native = 'nativeEvent' in ev ? (ev.nativeEvent as PointerEvent) : ev;
    const dial = dialRef.current;
    if (!dial) return null;
    const box = dial.getBoundingClientRect();
    const cx = box.left + box.width / 2;
    const cy = box.top + box.height / 2;

    const push = (x: number, y: number, t: number) => {
      const raw = Math.atan2(y - cy, x - cx);
      // Unwrap: atan2 jumps by 2π at the cut, and a single jump would read as a
      // reversal AND an enormous angular velocity.
      const prev = unwrapRef.current;
      let unwrapped = raw;
      if (prev) {
        let d = raw - prev.last;
        while (d > Math.PI) d -= 2 * Math.PI;
        while (d < -Math.PI) d += 2 * Math.PI;
        unwrapped = prev.turns + d;
      }
      unwrapRef.current = { last: raw, turns: unwrapped };
      samplesRef.current.push({ angle: unwrapped, radius: Math.hypot(x - cx, y - cy), t });
      return unwrapped;
    };

    const list =
      typeof native.getCoalescedEvents === 'function' ? native.getCoalescedEvents() : null;
    let last = 0;
    if (list && list.length > 0) {
      for (const c of list) last = push(c.clientX, c.clientY, c.timeStamp);
    } else {
      last = push(native.clientX, native.clientY, native.timeStamp);
    }
    lastMoveRef.current = native.timeStamp;
    return last;
  }, []);

  const onPointerDown = useCallback(
    (ev: React.PointerEvent<HTMLDivElement>) => {
      if (ev.button !== 0) return;
      draggingRef.current = true;
      samplesRef.current = [];
      unwrapRef.current = null;
      ev.currentTarget.setPointerCapture?.(ev.pointerId);
      record(ev);
      setState(IDLE_STATE);
    },
    [record],
  );

  useEffect(() => {
    const onMove = (ev: PointerEvent) => {
      if (!draggingRef.current) return;
      const before = samplesRef.current[samplesRef.current.length - 1]?.angle;
      const after = record(ev);
      if (after === null || before === undefined) return;
      const delta = after - before;
      setKnobAngle((k) => k + delta);
      setAngle((a) => a + (delta * 180) / Math.PI);
    };
    const onUp = (ev: PointerEvent) => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      const dial = dialRef.current;
      if (!dial) return;
      const payload: RotatePayload = {
        samples: samplesRef.current.slice(),
        dialRadius: RADIUS,
        finalErrorDeg: angle,
        releaseGapMs: ev.timeStamp - lastMoveRef.current,
        correct: Math.abs(angle) <= rung.tolerance,
      };
      const features = extractFeatures(
        payload.samples,
        payload.dialRadius,
        payload.finalErrorDeg,
        payload.releaseGapMs,
      );
      setState(evaluate(features, payload.correct));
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
  }, [record, angle, rung, instance]);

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
      title="Rotation challenge"
      blurb={
        <>
          Drag the knob around the dial until the scene is upright, within{' '}
          <strong>±{rung.tolerance}°</strong>. The only family whose gesture is an arc — and
          therefore the test of whether PIE follows a constrained path or cuts across it.
        </>
      }
      instance={instance}
      version={DETECTOR_VERSION}
    >
      <div className="card">
        <div
          id="dial"
          ref={dialRef}
          data-angle={angle.toFixed(2)}
          style={{ width: DIAL, height: DIAL }}
        >
          <canvas
            ref={sceneRef}
            width={DIAL}
            height={DIAL}
            style={{ transform: `rotate(${angle}deg)` }}
          />
          <div
            id="knob"
            onPointerDown={onPointerDown}
            style={{
              width: KNOB,
              height: KNOB,
              left: DIAL / 2 + RADIUS * Math.cos(knobAngle) - KNOB / 2,
              top: DIAL / 2 + RADIUS * Math.sin(knobAngle) - KNOB / 2,
            }}
          />
        </div>
        <VerdictLine
          verdict={state.verdict}
          score={state.score}
          answered={state.correct}
          flagged={state.flagged}
        />
        <p className="note" style={{ marginTop: 8 }}>
          off upright by <span className="mono">{angle.toFixed(1)}°</span>
        </p>
        <div className="row" style={{ marginTop: 12 }}>
          <button onClick={reset}>Reset</button>
        </div>
      </div>

      <DetectorTable
        rules={state.rules}
        empty="turn the dial until the scene is upright"
        note={
          <>
            <code>radial_deviation</code> is this repo checking its own work: a hand on a knob stays
            on the arc, and a path drawn between two endpoints cuts the chord. It is the assertion
            behind the curvature-constrained geometry, and it was written before that geometry
            existed — a detector written afterwards tends to be written around the engine. Scored on
            the server at this family&rsquo;s <em>calibrated</em> cut.
          </>
        }
      />

      <AgentPanel target="rotate" />
    </ChallengeShell>
  );
}
