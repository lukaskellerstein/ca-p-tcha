/**
 * GoCaptcha drag — the fourth and last of their modes (spec 04 §5).
 *
 * The two-dimensional cousin of `/gc-slide`: the piece starts at a position
 * their server chooses (`display_x`, `display_y`) and is dragged anywhere in
 * the frame rather than along a track. It completes the set, which matters for
 * one reason — spec 04 §5.3 records that GoCaptcha is **one detector behind
 * four modes**, so their four rows are correlated by construction and can never
 * be read as four independent confirmations. Having all four makes that
 * concrete rather than hypothetical.
 *
 * Their check is the same bounding-box compare as slide —
 * `slide.Validate(sx, sy, dx, dy, 4)` — so this is `answer` only, like the rest.
 */

import {
  AgentPanel,
  ChallengeShell,
  useChallengeInstance,
  useGoCaptcha,
  useTargetBridge,
  VerdictLine,
} from '@pie/ui';
import { useCallback, useEffect, useRef, useState } from 'react';

const SERVICE_VERSION = 'go-captcha-service@1.0.5';
const CHALLENGE_ID = 'drag-default';

export function App(): JSX.Element {
  const { instance } = useChallengeInstance('gc-drag');
  const { data, phase, submit, reset } = useGoCaptcha(CHALLENGE_ID);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const posRef = useRef({ x: 0, y: 0 });
  const draggingRef = useRef(false);
  const grabRef = useRef({ dx: 0, dy: 0 });
  const stageRef = useRef<HTMLDivElement | null>(null);

  // Their server picks where the piece starts; honour it rather than dropping
  // it at the origin, or the drag distance is not the one they generated.
  useEffect(() => {
    const start = { x: data?.display_x ?? 0, y: data?.display_y ?? 0 };
    setPos(start);
    posRef.current = start;
  }, [data]);

  // Registered once, reading through refs — deps on `pos` drop pointer events.
  useEffect(() => {
    const onMove = (ev: PointerEvent) => {
      const stage = stageRef.current;
      if (!draggingRef.current || !stage || !data) return;
      const b = stage.getBoundingClientRect();
      const x = Math.max(
        0,
        Math.min(data.master_width - data.thumb_width, ev.clientX - b.left - grabRef.current.dx),
      );
      const y = Math.max(
        0,
        Math.min(data.master_height - data.thumb_height, ev.clientY - b.top - grabRef.current.dy),
      );
      posRef.current = { x: Math.round(x), y: Math.round(y) };
      setPos(posRef.current);
    };
    const onUp = () => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      void submit(`${posRef.current.x},${posRef.current.y}`);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [data, submit]);

  const onReset = useCallback(() => reset(), [reset]);

  useTargetBridge({
    state: {
      verdict: phase === 'pass' ? 'pass' : phase === 'fail' ? 'fail' : 'undetermined',
      score: null,
      features: null,
      solved: phase === 'pass',
      answered: phase === 'pass',
      flagged: false,
    },
    reset: onReset,
    version: SERVICE_VERSION,
    instance: { ...instance, seed: data?.captcha_key ?? instance.seed, reproducible: false },
    verdictSource: 'thirdparty-local',
    telemetry: {
      family: 'gc-drag',
      instance: {
        family: 'gc-drag',
        seed: data?.captcha_key ?? '',
        difficulty: instance.difficulty,
      },
      challengeVersion: SERVICE_VERSION,
      payload: { release: pos, solved: phase === 'pass' },
    },
  });

  return (
    <ChallengeShell
      title="GoCaptcha drag (third party)"
      version={SERVICE_VERSION}
      blurb={
        <>
          The two-dimensional cousin of <code>/gc-slide</code> — GoCaptcha 1.0.5 (Apache-2.0),
          self-hosted. It completes their four modes, which share <strong>one detector</strong>: the
          four rows are correlated by construction and are never four independent results
          (spec&nbsp;04 §5.3).
        </>
      }
      instance={instance}
    >
      {data ? (
        <div className="gc-stage" ref={stageRef} style={{ width: data.master_width }}>
          <img src={data.master_image_base64} alt="" width={data.master_width} draggable={false} />
          <img
            className="gc-thumb"
            src={data.thumb_image_base64}
            alt=""
            width={data.thumb_width}
            draggable={false}
            style={{ left: pos.x, top: pos.y }}
            onPointerDown={(ev) => {
              if (phase !== 'ready') return;
              const b = ev.currentTarget.getBoundingClientRect();
              grabRef.current = { dx: ev.clientX - b.left, dy: ev.clientY - b.top };
              draggingRef.current = true;
            }}
          />
        </div>
      ) : (
        <p className="note">
          {phase === 'error' ? 'start it with services/gocaptcha/start.sh' : 'loading…'}
        </p>
      )}

      <VerdictLine
        verdict={phase === 'pass' ? 'pass' : phase === 'fail' ? 'fail' : 'undetermined'}
        score={null}
        answered={phase === 'pass'}
        flagged={false}
      />
      <p className="note">
        release at ({pos.x}, {pos.y}) &middot; their tolerance &plusmn;4&nbsp;px
      </p>

      <AgentPanel target="gc-drag" />
    </ChallengeShell>
  );
}
