import type { Telemetry } from '@pie/core';
import {
  AgentPanel,
  ChallengeShell,
  DetectorTable,
  GestureStats,
  useChallengeInstance,
  useTargetBridge,
  VerdictLine,
} from '@pie/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CHALLENGE_VERSION,
  type CheckboxPayload,
  type CheckboxState,
  DETECTOR_VERSION,
  type EnvironmentFeatures,
  evaluate,
  extractFeatures,
  IDLE_STATE,
  type Sample,
} from './detector.js';

/**
 * Read the runtime (spec 03 §5.6).
 *
 * Kept in the app rather than the detector so the detector stays a pure
 * function of its features and can be unit-tested without a browser. Every one
 * of these is a published API a real deployment reads today; none of them is
 * behaviour, and PIE moves none of them.
 */
function readEnvironment(): EnvironmentFeatures {
  const nav = navigator as Navigator & { deviceMemory?: number };
  let renderer = '';
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    renderer = ext ? String(gl?.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? '') : '';
  } catch {
    // A blocked or absent WebGL context is itself unusual, but it is not proof
    // of anything, so it scores as "not detected" rather than as a hit.
    renderer = '';
  }

  return {
    webdriver: nav.webdriver ? 1 : 0,
    headless_ua: /headless/i.test(nav.userAgent) ? 1 : 0,
    no_plugins: (nav.plugins?.length ?? 0) === 0 ? 1 : 0,
    software_renderer: /swiftshader|llvmpipe|software/i.test(renderer) ? 1 : 0,
    window_anomaly: window.outerWidth === 0 || window.outerHeight === 0 ? 1 : 0,
    thin_navigator:
      (nav.languages?.length ?? 0) === 0 || (nav.hardwareConcurrency ?? 0) === 0 ? 1 : 0,
  };
}

/**
 * "I'm not a robot" — the reCAPTCHA v2 checkbox (spec 03 §5.6).
 *
 * No puzzle at all. Answering is free, so the family carries all its information
 * in the flag — and it is the one place in this survey where behaviour and
 * environment can be measured apart from each other.
 */
export function App(): JSX.Element {
  const { instance } = useChallengeInstance('checkbox');

  const samplesRef = useRef<Sample[]>([]);
  const readyAtRef = useRef(performance.now());
  const otherActivityRef = useRef(0);

  const [checked, setChecked] = useState(false);
  const [state, setState] = useState<CheckboxState>(IDLE_STATE);
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);

  useEffect(() => {
    const onMove = (ev: PointerEvent) => {
      const list = typeof ev.getCoalescedEvents === 'function' ? ev.getCoalescedEvents() : null;
      if (list && list.length > 0) {
        for (const c of list)
          samplesRef.current.push({ x: c.clientX, y: c.clientY, t: c.timeStamp });
      } else {
        samplesRef.current.push({ x: ev.clientX, y: ev.clientY, t: ev.timeStamp });
      }
      if (samplesRef.current.length > 6000) samplesRef.current.splice(0, 3000);
    };
    const onOther = () => {
      otherActivityRef.current++;
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('scroll', onOther, { passive: true });
    window.addEventListener('keydown', onOther);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('scroll', onOther);
      window.removeEventListener('keydown', onOther);
    };
  }, []);

  const reset = useCallback(() => {
    samplesRef.current = [];
    otherActivityRef.current = 0;
    readyAtRef.current = performance.now();
    setChecked(false);
    setState(IDLE_STATE);
    setTelemetry(null);
  }, []);

  const onClick = useCallback(
    (ev: React.PointerEvent<HTMLDivElement>) => {
      const box = ev.currentTarget.getBoundingClientRect();
      // The page *observes*; the detector *reduces*. The environment block is
      // read here because `navigator`, the plugin list and the WebGL renderer
      // are only visible in the page — nothing downstream can re-derive them
      // (spec 04 §4.2).
      const payload: CheckboxPayload = {
        samples: samplesRef.current.slice(),
        readyAtMs: readyAtRef.current,
        clickAtMs: ev.timeStamp,
        click: { x: ev.clientX, y: ev.clientY },
        box: { left: box.left, top: box.top, width: box.width, height: box.height },
        otherActivity: otherActivityRef.current,
        environment: readEnvironment(),
      };

      setChecked(true);
      setState(evaluate(extractFeatures(payload)));
      setTelemetry({
        family: instance.family,
        instance,
        challengeVersion: CHALLENGE_VERSION,
        payload,
      });
    },
    [instance],
  );

  useTargetBridge({
    state: {
      verdict: state.verdict,
      score: state.score,
      // The two halves travel in `features` as well as on the page (§5.6).
      //
      // Without them a run record carries one blended number, and the finding
      // this family exists for — *which* half did the flagging — cannot be
      // recovered from it afterwards. The page showing them is not enough: the
      // harness reads the bridge, not the screen.
      features: state.features
        ? {
            ...(state.features as unknown as Record<string, number>),
            behaviour_score: state.behaviour_score ?? 0,
            environment_score: state.environment_score ?? 0,
          }
        : null,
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

  const behaviour = state.rules.filter((r) => r.half === 'behaviour');
  const environment = state.rules.filter((r) => r.half === 'environment');

  return (
    <ChallengeShell
      title="Behavioural checkbox"
      blurb={
        <>
          One click, no puzzle — the reCAPTCHA v2 checkbox. <strong>Answering is free</strong>,
          including for the negative control, so this family reports no meaningful solve rate:
          everything it knows is in the flag.
        </>
      }
      instance={instance}
      version={DETECTOR_VERSION}
    >
      <div className="card">
        <div className="widget">
          <div id="box" className={checked ? 'checked' : ''} onPointerUp={onClick}>
            {checked ? '✓' : ''}
          </div>
          <span className="label">I&rsquo;m not a robot</span>
        </div>
        <VerdictLine
          verdict={state.verdict}
          score={state.score}
          answered={state.correct}
          flagged={state.flagged}
        />
        <p className="note" style={{ marginTop: 8 }}>
          behaviour{' '}
          <span className="mono">
            {state.behaviour_score === null ? '—' : state.behaviour_score.toFixed(3)}
          </span>{' '}
          &middot; environment{' '}
          <span className="mono">
            {state.environment_score === null ? '—' : state.environment_score.toFixed(3)}
          </span>{' '}
          &middot; <strong>never averaged</strong>
        </p>
        <div className="row" style={{ marginTop: 12 }}>
          <button onClick={reset}>Reset</button>
        </div>
      </div>

      <DetectorTable
        rules={behaviour}
        empty="click the box"
        note={
          <>
            <strong>Behaviour.</strong> Everything a motor model can shape: how the pointer
            approached, how long the page was open, where inside the box the click landed. Scored on
            the server at this family&rsquo;s <em>calibrated</em> cut.
          </>
        }
      />

      <DetectorTable
        rules={environment}
        empty="click the box"
        note={
          <>
            <strong>Environment.</strong> What the browser says it is —{' '}
            <code>navigator.webdriver</code>, the user agent, the WebGL renderer. PIE moves none of
            it, and this repo deliberately adds nothing that does: a fingerprint-masking kit is
            detection evasion whatever it is called, and the finding is more useful than the
            workaround. If this half separates at ~1.0 while behaviour does not, the honest
            conclusion is that the defence that works here has nothing to do with behaviour.
          </>
        }
      />

      <GestureStats samples={samplesRef.current.slice(-400)} what="approach" />
      <AgentPanel target="checkbox" />
    </ChallengeShell>
  );
}
