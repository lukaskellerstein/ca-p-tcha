/**
 * Cap — a third-party CAPTCHA, self-hosted (spec 04 §5).
 *
 * The first challenge in this repository that **we did not write**. Everything
 * else under `apps/target-*` is a replica built here, with a detector built
 * here, cut at a threshold chosen here — which is exactly the confound spec 04
 * §1 exists to resolve. Cap's mechanism and its work factor were chosen by
 * people who deploy it, so it is an external anchor rather than another
 * measurement of our own opinions.
 *
 * Apache-2.0, `@cap.js/widget` 0.1.57 against `@cap.js/server` 4.0.5. It runs
 * entirely on this machine: the widget talks to `/api/cap/*` on the same origin
 * and nothing leaves the host, which is what keeps it in the same
 * authorisation tier as the local replicas rather than the vendor tier of §6.
 *
 * ## What this family reports, and what it deliberately does not
 *
 * `answered` and `flagged` are both **degenerate**. Proof-of-work contains no
 * human signal by construction — an agent passes it exactly as a browser does,
 * because the browser is what does the work. Reporting a solve rate here would
 * publish a 100% that means nothing (spec 03 §3.2 made the same point about
 * `/checkbox`).
 *
 * What is real is the **cost**: PoW's defence was never behavioural, it is
 * economic, and economics are measurable. So this page reports the wall-clock a
 * client spends per solve, and the question the family actually answers is
 * whether that cost is even visible next to the minutes an agent already spends
 * on inference (spec 04 §5.2).
 */

import {
  AgentPanel,
  ChallengeShell,
  useChallengeInstance,
  useTargetBridge,
  VerdictLine,
} from '@pie/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import '@cap.js/widget';

/** Recorded so a surprising number can be traced to a library update (§8.6). */
const WIDGET_VERSION = '0.1.57';

type Phase = 'idle' | 'working' | 'solved' | 'error';

export function App(): JSX.Element {
  const { instance } = useChallengeInstance('cap');
  const hostRef = useRef<HTMLDivElement | null>(null);
  const startedAtRef = useRef<number | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [solveMs, setSolveMs] = useState<number | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  // The widget is a custom element, so it is created imperatively rather than
  // rendered: React would otherwise re-create it on every state change and
  // restart the work it is in the middle of.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    host.replaceChildren();
    setPhase('idle');
    setSolveMs(null);
    setToken(null);

    const el = document.createElement('cap-widget');
    el.setAttribute('data-cap-api-endpoint', '/api/cap/');
    el.setAttribute('data-cap-hidden-field-name', 'cap-token');

    // The clock starts when the user commits, NOT on Cap's own `progress`
    // event. Measured against `progress` the three difficulty rungs came out at
    // 72 / 84 / 72 ms — indistinguishable, which cannot be right for a work
    // factor of 16^3 against 16^5. `progress` evidently fires partway through,
    // so timing from it measures the tail and not the work.
    const onStart = () => {
      if (startedAtRef.current === null) {
        startedAtRef.current = performance.now();
        setPhase('working');
      }
    };
    const onSolve = (ev: Event) => {
      const started = startedAtRef.current ?? performance.now();
      setSolveMs(performance.now() - started);
      const detail = (ev as CustomEvent<{ token?: string }>).detail;
      setToken(detail?.token ?? null);
      setPhase('solved');
    };
    const onError = () => setPhase('error');

    el.addEventListener('pointerdown', onStart);
    el.addEventListener('progress', onStart);
    el.addEventListener('solve', onSolve);
    el.addEventListener('error', onError);
    host.appendChild(el);

    return () => {
      el.removeEventListener('pointerdown', onStart);
      el.removeEventListener('progress', onStart);
      el.removeEventListener('solve', onSolve);
      el.removeEventListener('error', onError);
    };
  }, [nonce]);

  const reset = useCallback(() => {
    startedAtRef.current = null;
    setNonce((n) => n + 1);
  }, []);

  useTargetBridge({
    state: {
      verdict: phase === 'solved' ? 'pass' : phase === 'error' ? 'fail' : 'undetermined',
      // No score and no features: Cap publishes a verdict, not a feature vector.
      // The offline discriminator is the only feature-level instrument for this
      // row, and it scores OUR delivered motion — never their detector (§7).
      score: null,
      features: null,
      solved: phase === 'solved',
      // Degenerate by construction. Anything that runs the widget answers
      // correctly, including the negative control.
      answered: phase === 'solved',
      flagged: false,
    },
    reset,
    version: `cap-widget-${WIDGET_VERSION}`,
    // `seed` is Cap's own challenge token — an identifier for the instance, not
    // something we can regenerate. `reproducible: false` is what stops a run
    // record claiming a replayability it does not have (§7).
    instance: { ...instance, seed: token ?? instance.seed, reproducible: false },
    verdictSource: 'thirdparty-local',
    telemetry: {
      family: 'cap',
      instance: { family: 'cap', seed: token ?? '', difficulty: instance.difficulty },
      challengeVersion: `cap-widget-${WIDGET_VERSION}`,
      payload: { solveMs, solved: phase === 'solved' },
    },
  });

  return (
    <ChallengeShell
      title="Cap — proof-of-work (third party)"
      version={`cap-widget-${WIDGET_VERSION}`}
      blurb={
        <>
          A CAPTCHA <strong>we did not write</strong>: Cap 0.1.57 (Apache-2.0), self-hosted, no
          network egress. Proof-of-work has no human signal — the browser does the work and an agent
          passes exactly as a person does — so <code>answered</code> and <code>flagged</code> are
          degenerate here. The measurement is the <strong>cost</strong>.
        </>
      }
      instance={instance}
    >
      <div ref={hostRef} className="widget-host" />

      <VerdictLine
        verdict={phase === 'solved' ? 'pass' : phase === 'error' ? 'fail' : 'undetermined'}
        score={null}
        answered={phase === 'solved'}
        flagged={false}
      />
      <p className="note">
        {phase === 'solved'
          ? `solved in ${solveMs === null ? '—' : `${Math.round(solveMs)} ms`}`
          : phase === 'working'
            ? 'hashing…'
            : phase === 'error'
              ? 'the widget reported an error'
              : 'idle'}
      </p>

      <table className="rules">
        <tbody>
          <tr>
            <td>solve_ms</td>
            <td>{solveMs === null ? '—' : Math.round(solveMs)}</td>
            <td>wall-clock the client spent hashing — the whole finding of this family</td>
          </tr>
          <tr>
            <td>difficulty</td>
            <td>{instance.difficulty}</td>
            <td>mapped onto Cap&rsquo;s own work factor (spec 04 §5.6)</td>
          </tr>
        </tbody>
      </table>

      <AgentPanel target="cap" />
    </ChallengeShell>
  );
}
