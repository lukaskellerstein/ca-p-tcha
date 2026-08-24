/**
 * GoCaptcha click — a third-party challenge we did not write (spec 04 §5).
 *
 * The counterpart to our own `/grid` and `/tiles`: pick the right things, in
 * the right order. It is the most interesting of the four GoCaptcha modes for
 * this project, because `/grid` is where Experiment 03's headline came from —
 * *"a motor model cannot synthesise attention"*, on the strength of flagging
 * PIE 30/30. Calibrated to a measured 5% false-positive rate, `grid-2` flags
 * PIE 0% and lets the straight-line control through 9 times in 10.
 *
 * So the obvious question is what a deployed click-captcha checks instead. The
 * answer, from their source, is `click.Validate(sx, sy, dx, dy, w, h, padding)`
 * — a bounding box per dot. **Not the order, not the dwell, not what the
 * pointer looked at and rejected.** Every feature `grid-1` was built around is
 * absent, and structurally so: the browser posts `"x1,y1,x2,y2"` and nothing
 * else.
 *
 * That is worth having on screen next to ours, which is why the page carries
 * the `not behavioural` banner.
 */

import {
  AgentPanel,
  ChallengeShell,
  useChallengeInstance,
  useGoCaptcha,
  useTargetBridge,
  VerdictLine,
} from '@pie/ui';
import { useCallback, useState } from 'react';

const SERVICE_VERSION = 'go-captcha-service@1.0.5';
const CHALLENGE_ID = 'click-default-ch';

type Dot = { x: number; y: number };

export function App(): JSX.Element {
  const { instance } = useChallengeInstance('gc-click');
  const { data, phase, submit, reset } = useGoCaptcha(CHALLENGE_ID);
  const [dots, setDots] = useState<Dot[]>([]);

  const onReset = useCallback(() => {
    setDots([]);
    reset();
  }, [reset]);

  const onPick = useCallback(
    (ev: React.PointerEvent<HTMLImageElement>) => {
      if (phase !== 'ready') return;
      const b = ev.currentTarget.getBoundingClientRect();
      setDots((d) => [
        ...d,
        { x: Math.round(ev.clientX - b.left), y: Math.round(ev.clientY - b.top) },
      ]);
    },
    [phase],
  );

  const onVerify = useCallback(() => {
    // `"x1,y1,x2,y2,…"` — read from `internal/logic/click.go`, which splits on
    // commas and walks the dots in pairs.
    void submit(dots.flatMap((d) => [d.x, d.y]).join(','));
  }, [dots, submit]);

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
      family: 'gc-click',
      instance: {
        family: 'gc-click',
        seed: data?.captcha_key ?? '',
        difficulty: instance.difficulty,
      },
      challengeVersion: SERVICE_VERSION,
      payload: { dots, solved: phase === 'pass' },
    },
  });

  return (
    <ChallengeShell
      title="GoCaptcha click (third party)"
      version={SERVICE_VERSION}
      blurb={
        <>
          A click challenge <strong>we did not write</strong> — GoCaptcha 1.0.5 (Apache-2.0),
          self-hosted. The counterpart to <code>/grid</code>. Theirs checks a bounding box per dot;
          ours scored <em>deliberation</em> — what the pointer hovered and rejected — which their
          API has no way to see.
        </>
      }
      instance={instance}
    >
      {data ? (
        <>
          <img
            className="gc-prompt"
            src={data.thumb_image_base64}
            alt="what to click, in order"
            width={data.thumb_width}
            draggable={false}
          />
          <div className="gc-stage" style={{ width: data.master_width }}>
            <img
              src={data.master_image_base64}
              alt=""
              width={data.master_width}
              draggable={false}
              onPointerDown={onPick}
              style={{ cursor: phase === 'ready' ? 'crosshair' : 'default' }}
            />
            {dots.map((d, i) => (
              <span
                // Dots are append-only within an attempt, so the index is a
                // stable identity here.
                key={`${d.x},${d.y},${i}`}
                className="gc-dot"
                style={{ left: d.x - 11, top: d.y - 11 }}
              >
                {i + 1}
              </span>
            ))}
          </div>
          <button
            type="button"
            onClick={onVerify}
            disabled={phase !== 'ready' || dots.length === 0}
          >
            Verify {dots.length > 0 ? `(${dots.length})` : ''}
          </button>
        </>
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

      <AgentPanel target="gc-click" />
    </ChallengeShell>
  );
}
