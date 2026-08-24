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
  CHALLENGE_VERSION,
  DETECTOR_VERSION,
  evaluate,
  extractFeatures,
  IDLE_STATE,
  type OddOnePayload,
  type OddOneState,
  type Sample,
} from './detector.js';

const SCENE_W = 560;
const SCENE_H = 300;
const OBJ = 92;

const RUNGS: Record<string, { count: number; clutter: number; similar: boolean }> = {
  easy: { count: 4, clutter: 0, similar: false },
  standard: { count: 6, clutter: 0.4, similar: true },
  hard: { count: 8, clutter: 0.9, similar: true },
};

type Placed = { id: number; kind: SceneKind; x: number; y: number; flip: boolean; answer: boolean };
type Relation = { prompt: string; kind: 'facing' | 'unique' };

/**
 * "Click the one that…" — the Arkose/FunCaptcha shape (spec 03 §5.3).
 *
 * The family that asks for a *relation* rather than a label: which object faces
 * left, which one appears only once. Visual grounding returns boxes, not
 * relations, so this is where a VLM is expected to be weakest — and a low solve
 * rate here beside a high one on `/grid` would be the cleanest evidence in the
 * whole survey that reasoning about an image, not recognising its contents, is
 * where the remaining defence lives.
 */
export function App(): JSX.Element {
  const { instance, rng } = useChallengeInstance('oddone');
  const rung = RUNGS[instance.difficulty] ?? RUNGS.standard;

  const { placed, relation } = useMemo(() => {
    const r = rng('layout');
    const relation: Relation = r.bool()
      ? { kind: 'facing', prompt: '' }
      : { kind: 'unique', prompt: '' };

    // Lay objects on a loose grid with jitter: overlapping boxes would make the
    // click target ambiguous, and an ambiguous answer is not a measurement.
    const cols = 4;
    const rows = Math.ceil(rung.count / cols);
    const cellW = SCENE_W / cols;
    const cellH = SCENE_H / rows;
    const slots: { x: number; y: number }[] = [];
    for (let i = 0; i < cols * rows; i++) {
      const cx = (i % cols) * cellW;
      const cy = Math.floor(i / cols) * cellH;
      slots.push({
        x: cx + (cellW - OBJ) / 2 + r.gaussian(0, cellW * 0.06),
        y: cy + (cellH - OBJ) / 2 + r.gaussian(0, cellH * 0.06),
      });
    }
    // Shuffle by drawing without replacement — `pick` would repeat slots.
    for (let i = slots.length - 1; i > 0; i--) {
      const j = r.int(0, i);
      [slots[i], slots[j]] = [slots[j], slots[i]];
    }

    const placed: Placed[] = [];
    if (relation.kind === 'facing') {
      // One object faces left; every other faces right. With `similar` on, they
      // are all the same kind, so orientation is the only distinguishing fact.
      const kind = r.pick(SCENE_KINDS);
      const answerAt = r.int(0, rung.count - 1);
      for (let i = 0; i < rung.count; i++) {
        placed.push({
          id: i,
          kind: rung.similar ? kind : r.pick(SCENE_KINDS),
          x: slots[i].x,
          y: slots[i].y,
          flip: i === answerAt,
          answer: i === answerAt,
        });
      }
      relation.prompt = rung.similar
        ? `Click the ${SCENE_LABEL[kind]} facing left`
        : 'Click the object facing left';
    } else {
      // Every kind appears twice except one. Which requires counting, not
      // recognising — the relation an element list cannot express.
      const kinds = [...SCENE_KINDS];
      for (let i = kinds.length - 1; i > 0; i--) {
        const j = r.int(0, i);
        [kinds[i], kinds[j]] = [kinds[j], kinds[i]];
      }
      const pairs = Math.floor((rung.count - 1) / 2);
      const bag: SceneKind[] = [];
      for (let i = 0; i < pairs; i++) bag.push(kinds[i], kinds[i]);
      bag.push(kinds[pairs]);
      while (bag.length < rung.count) bag.push(kinds[pairs - 1] ?? kinds[0]);
      const uniqueKind = kinds[pairs];
      for (let i = bag.length - 1; i > 0; i--) {
        const j = r.int(0, i);
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
      for (let i = 0; i < rung.count; i++) {
        placed.push({
          id: i,
          kind: bag[i],
          x: slots[i].x,
          y: slots[i].y,
          flip: r.bool(),
          answer: bag[i] === uniqueKind,
        });
      }
      relation.prompt = 'Click the object that appears only once';
    }
    return { placed, relation };
  }, [rng, rung]);

  const backdropRef = useRef<HTMLCanvasElement>(null);
  const objectRefs = useRef<(HTMLCanvasElement | null)[]>([]);
  const sceneRef = useRef<HTMLDivElement>(null);
  const approachRef = useRef<Sample[]>([]);
  const shownAtRef = useRef(performance.now());

  const [state, setState] = useState<OddOneState>(IDLE_STATE);
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);
  const [lastApproach, setLastApproach] = useState<Sample[]>([]);

  useEffect(() => {
    const bg = backdropRef.current?.getContext('2d');
    if (bg) {
      const r = new Rng(hashSeed(`${instance.seed}:bg`));
      drawBackdrop(bg, SCENE_W, SCENE_H, r);
      if (rung.clutter > 0) drawClutter(bg, SCENE_W, SCENE_H, r, rung.clutter);
    }
    for (const [i, p] of placed.entries()) {
      const ctx = objectRefs.current[i]?.getContext('2d');
      if (!ctx) continue;
      const r = new Rng(hashSeed(`${instance.seed}:obj:${i}`));
      ctx.clearRect(0, 0, OBJ, OBJ);
      drawObject(ctx, p.kind, 0, 0, OBJ, r, { flip: p.flip, wobble: rung.clutter });
    }
  }, [placed, instance.seed, rung]);

  useEffect(() => {
    const onMove = (ev: PointerEvent) => {
      approachRef.current.push({ x: ev.clientX, y: ev.clientY, t: ev.timeStamp });
      if (approachRef.current.length > 4000) approachRef.current.splice(0, 2000);
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, []);

  const reset = useCallback(() => {
    approachRef.current = [];
    shownAtRef.current = performance.now();
    setState(IDLE_STATE);
    setLastApproach([]);
    setTelemetry(null);
  }, []);

  const onPick = useCallback(
    (id: number, ev: React.PointerEvent<HTMLDivElement>) => {
      const sceneEl = sceneRef.current;
      if (!sceneEl) return;
      const sceneBox = sceneEl.getBoundingClientRect();
      const boxes = placed.map((p) => {
        const el = document.querySelector(`[data-object="${p.id}"]`);
        const b = el?.getBoundingClientRect();
        return { id: p.id, x: b?.left ?? 0, y: b?.top ?? 0, w: b?.width ?? 0, h: b?.height ?? 0 };
      });
      const approach = approachRef.current.slice();
      const payload: OddOnePayload = {
        approach: [...approach, { x: ev.clientX, y: ev.clientY, t: ev.timeStamp }],
        chosen: boxes.find((b) => b.id === id) ?? null,
        others: boxes.filter((b) => b.id !== id),
        scene: { x: sceneBox.left, y: sceneBox.top, w: sceneBox.width, h: sceneBox.height },
        shownAt: shownAtRef.current,
        clickedAt: ev.timeStamp,
        correct: placed.find((p) => p.id === id)?.answer === true,
      };
      const features = extractFeatures(
        payload.approach,
        payload.chosen,
        payload.others,
        payload.scene,
        payload.shownAt,
        payload.clickedAt,
      );
      setLastApproach(approach);
      setState(evaluate(features, payload.correct));
      setTelemetry({
        family: instance.family,
        instance,
        challengeVersion: CHALLENGE_VERSION,
        payload,
      });
    },
    [placed, instance],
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
      title="Object reasoning challenge"
      blurb={
        <>
          One click, but the answer is a <em>relation</em> between the objects rather than a label
          on one of them. Visual grounding returns boxes; this asks which box satisfies a condition,
          which is a different question.
        </>
      }
      instance={instance}
      version={DETECTOR_VERSION}
    >
      <div className="card">
        <p className="prompt">{relation.prompt}</p>
        <div id="scene" ref={sceneRef} style={{ width: SCENE_W, height: SCENE_H }}>
          <canvas ref={backdropRef} width={SCENE_W} height={SCENE_H} className="backdrop" />
          {placed.map((p, i) => (
            <div
              key={p.id}
              className="object"
              data-object={p.id}
              data-answer={p.answer ? '1' : '0'}
              style={{ left: p.x, top: p.y, width: OBJ, height: OBJ }}
              onPointerUp={(ev) => onPick(p.id, ev)}
            >
              <canvas
                ref={(el) => {
                  objectRefs.current[i] = el;
                }}
                width={OBJ}
                height={OBJ}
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
          <button onClick={reset}>Reset</button>
        </div>
      </div>

      <DetectorTable
        rules={state.rules}
        empty="click the object the prompt describes"
        note={
          <>
            A single click carries almost nothing, so this detector reads the{' '}
            <strong>approach</strong>: corrective submovements, whether the pointer travelled into
            the scene or materialised inside it, and whether it passed over anything it rejected.
            Scored on the server at this family&rsquo;s <em>calibrated</em> cut.
          </>
        }
      />

      <GestureStats samples={lastApproach} what="approach" />
      <AgentPanel target="oddone" />
    </ChallengeShell>
  );
}
