/**
 * GoCaptcha rotate — a third-party challenge we did not write (spec 04 §5).
 *
 * The counterpart to our own `/rotate`, and it earns its place the same way
 * `/gc-slide` does: our rotation detector stopped catching the straight-line
 * negative control once it was calibrated to a measured 5% false-positive rate
 * (it escaped on 3 of 10 trials). So `rotate-1`'s Experiment 03 numbers were an
 * artefact of a threshold that happened to be paranoid, and the honest next
 * question is what a rotation challenge somebody deploys actually checks.
 *
 * The answer, read from their source: `rotate.Validate(angle, dAngle, padding)`
 * returns `angle + dAngle` within padding of 360. **An angle comparison and
 * nothing else.** Our `/rotate` scores `radial_deviation` — whether the pointer
 * stayed on the dial rather than cutting the chord — and theirs cannot, because
 * the browser sends them a single integer.
 *
 * That contrast is the point of having it, and the page says so in its banner
 * so the two flag rates are never read as comparable.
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
const CHALLENGE_ID = 'rotate-default';

export function App(): JSX.Element {
  const { instance } = useChallengeInstance('gc-rotate');
  const { data, phase, submit, reset } = useGoCaptcha(CHALLENGE_ID);
  const [angle, setAngle] = useState(0);
  const angleRef = useRef(0);
  const draggingRef = useRef(false);
  const dialRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setAngle(0);
    angleRef.current = 0;
  }, [data]);

  // Registered once, reading through refs — listing `angle` in the deps tears
  // the listeners down on every frame and drops pointer events.
  useEffect(() => {
    const onMove = (ev: PointerEvent) => {
      const dial = dialRef.current;
      if (!draggingRef.current || !dial) return;
      const b = dial.getBoundingClientRect();
      const cx = b.left + b.width / 2;
      const cy = b.top + b.height / 2;
      // Screen angle from the dial centre, normalised to [0, 360).
      let deg = (Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180) / Math.PI + 90;
      deg = ((deg % 360) + 360) % 360;
      angleRef.current = Math.round(deg);
      setAngle(Math.round(deg));
    };
    const onUp = () => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      // A plain integer — `strconv.ParseInt` in their handler, no pair.
      void submit(String(angleRef.current));
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [submit]);

  const onReset = useCallback(() => reset(), [reset]);
  const size = data?.thumb_size ?? data?.thumb_width ?? 170;

  useTargetBridge({
    state: {
      verdict: phase === 'pass' ? 'pass' : phase === 'fail' ? 'fail' : 'undetermined',
      score: null,
      features: null,
      solved: phase === 'pass',
      answered: phase === 'pass',
      // Their verdict has no behavioural half to report.
      flagged: false,
    },
    reset: onReset,
    version: SERVICE_VERSION,
    instance: { ...instance, seed: data?.captcha_key ?? instance.seed, reproducible: false },
    verdictSource: 'thirdparty-local',
    telemetry: {
      family: 'gc-rotate',
      instance: {
        family: 'gc-rotate',
        seed: data?.captcha_key ?? '',
        difficulty: instance.difficulty,
      },
      challengeVersion: SERVICE_VERSION,
      payload: { releaseAngle: angle, solved: phase === 'pass' },
    },
  });

  return (
    <ChallengeShell
      title="GoCaptcha rotate (third party)"
      version={SERVICE_VERSION}
      blurb={
        <>
          A rotation challenge <strong>we did not write</strong> — GoCaptcha 1.0.5 (Apache-2.0),
          self-hosted. The counterpart to <code>/rotate</code>, whose own detector stopped catching
          the negative control once calibrated. Theirs compares <em>one integer angle</em>; ours
          scored whether the pointer stayed on the dial.
        </>
      }
      instance={instance}
    >
      {data ? (
        <div className="gc-stage" ref={dialRef} style={{ width: data.master_width }}>
          <img src={data.master_image_base64} alt="" width={data.master_width} draggable={false} />
          <img
            className="gc-dial"
            src={data.thumb_image_base64}
            alt=""
            width={size}
            draggable={false}
            style={{
              left: (data.master_width - size) / 2,
              top: (data.master_height - size) / 2,
              transform: `rotate(${angle}deg)`,
            }}
            onPointerDown={() => {
              if (phase === 'ready') draggingRef.current = true;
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
      <p className="note">release angle = {angle}&deg;</p>

      <AgentPanel target="gc-rotate" />
    </ChallengeShell>
  );
}
