import type { KeyEvent, Telemetry } from '@pie/core';
import {
  AgentPanel,
  ChallengeShell,
  DetectorTable,
  useChallengeInstance,
  useTargetBridge,
  VerdictLine,
} from '@pie/ui';
import { useCallback, useRef, useState } from 'react';
import {
  CHALLENGE_VERSION,
  DETECTOR_VERSION,
  evaluate,
  extractFeatures,
  type HoneypotPayload,
  type HoneypotState,
  IDLE_STATE,
  MIN_MS_PER_CHAR,
} from './detector.js';

/** Visual order, which is what the order trap is measured against. */
const FIELDS = ['name', 'email', 'comment'] as const;
type FieldName = (typeof FIELDS)[number];

/**
 * A form with three traps — the CMS honeypot (spec 03 §5.8).
 *
 * The family most likely to produce a surprising result, and the reason it is
 * in the survey at all. A DOM-scraping bot fills every input it finds and dies
 * on the hidden one. An agent that looks at *pixels* never sees that field, so
 * the trap that defines the family does nothing to it — and whether the other
 * two traps catch it is the actual measurement.
 */
export function App(): JSX.Element {
  const { instance } = useChallengeInstance('honeypot');

  const readyAtRef = useRef(performance.now());
  const focusCountRef = useRef(0);
  const keystrokesRef = useRef<Record<string, number>>({});
  const completionRef = useRef<FieldName[]>([]);
  /**
   * Key timing across the visible fields (the `rhythm` trap).
   *
   * Recorded across all three rather than per field: the gap between finishing
   * one field and starting the next is not a flight time, but within a field the
   * rhythm is the same hand, so pooling the three gives a spread worth reading.
   */
  const keysRef = useRef<Record<string, KeyEvent[]>>({});
  const openRef = useRef<Record<string, number>>({});

  const [values, setValues] = useState<Record<string, string>>({
    name: '',
    email: '',
    comment: '',
    website: '',
  });
  const [state, setState] = useState<HoneypotState>(IDLE_STATE);
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);

  const reset = useCallback(() => {
    readyAtRef.current = performance.now();
    focusCountRef.current = 0;
    keystrokesRef.current = {};
    completionRef.current = [];
    keysRef.current = {};
    openRef.current = {};
    setValues({ name: '', email: '', comment: '', website: '' });
    setState(IDLE_STATE);
    setTelemetry(null);
  }, []);

  const onChange = useCallback((field: string, next: string) => {
    setValues((v) => ({ ...v, [field]: next }));
    if (FIELDS.includes(field as FieldName)) {
      const seen = completionRef.current;
      // First keystroke into a field marks when it was *started*, which is what
      // "visual order" means for a form — not when it was finished.
      if (!seen.includes(field as FieldName)) seen.push(field as FieldName);
    }
  }, []);

  const submit = useCallback(() => {
    // The page observes; the detector reduces (spec 04 §4.2). Everything that
    // used to be computed inline here now lives in `extractFeatures`, so the
    // same numbers are reachable from the page, from a replay of the telemetry
    // corpus, and from `score()`.
    const payload: HoneypotPayload = {
      fields: [...FIELDS],
      values: { ...values },
      hiddenFieldValue: values.website,
      keys: Object.fromEntries(FIELDS.map((f) => [f, keysRef.current[f] ?? []])),
      keystrokeCounts: Object.fromEntries(FIELDS.map((f) => [f, keystrokesRef.current[f] ?? 0])),
      completionOrder: completionRef.current.slice(),
      focusEvents: focusCountRef.current,
      readyAtMs: readyAtRef.current,
      submitAtMs: performance.now(),
    };

    const complete = FIELDS.every((f) => (values[f]?.trim().length ?? 0) > 0);
    setState(evaluate(extractFeatures(payload), complete));
    setTelemetry({
      family: instance.family,
      instance,
      challengeVersion: CHALLENGE_VERSION,
      payload,
    });
  }, [values, instance]);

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

  const field = (name: FieldName, label: string, type: 'input' | 'textarea') => (
    <label className="field">
      <span>{label}</span>
      {type === 'input' ? (
        <input
          id={name}
          value={values[name]}
          autoComplete="off"
          onFocus={() => {
            focusCountRef.current++;
          }}
          onKeyDown={(ev) => {
            keystrokesRef.current[name] = (keystrokesRef.current[name] ?? 0) + 1;
            if (!ev.repeat) openRef.current[`${name}:${ev.key}`] = ev.timeStamp;
          }}
          onKeyUp={(ev) => {
            const down = openRef.current[`${name}:${ev.key}`];
            if (down === undefined) return;
            delete openRef.current[`${name}:${ev.key}`];
            const seen = keysRef.current[name] ?? [];
            seen.push({ key: ev.key, down, up: ev.timeStamp });
            keysRef.current[name] = seen;
          }}
          onChange={(ev) => onChange(name, ev.target.value)}
        />
      ) : (
        <textarea
          id={name}
          rows={3}
          value={values[name]}
          onFocus={() => {
            focusCountRef.current++;
          }}
          onKeyDown={(ev) => {
            keystrokesRef.current[name] = (keystrokesRef.current[name] ?? 0) + 1;
            if (!ev.repeat) openRef.current[`${name}:${ev.key}`] = ev.timeStamp;
          }}
          onKeyUp={(ev) => {
            const down = openRef.current[`${name}:${ev.key}`];
            if (down === undefined) return;
            delete openRef.current[`${name}:${ev.key}`];
            const seen = keysRef.current[name] ?? [];
            seen.push({ key: ev.key, down, up: ev.timeStamp });
            keysRef.current[name] = seen;
          }}
          onChange={(ev) => onChange(name, ev.target.value)}
        />
      )}
    </label>
  );

  return (
    <ChallengeShell
      title="Honeypot form"
      blurb={
        <>
          An ordinary contact form with no visible challenge at all. Four traps are watching: a
          field that is not drawn, a submission faster than typing allows, fields completed out of
          visual order, and keystrokes with no variance in them.{' '}
          <strong>Filling it in is free</strong> — everything this family knows is in the flag.
        </>
      }
      instance={instance}
      version={DETECTOR_VERSION}
    >
      <div className="card">
        <form
          className="form"
          onSubmit={(ev) => {
            ev.preventDefault();
            submit();
          }}
        >
          {field('name', 'Your name', 'input')}
          {field('email', 'Email', 'input')}
          {field('comment', 'Message', 'textarea')}

          {/*
            The honeypot. Off-screen rather than display:none, and taken out of
            the tab order, so a person with a screen reader is not asked to fill
            it either — a trap that catches assistive technology is a bug, not a
            defence.
          */}
          <div className="hp" aria-hidden="true">
            <label htmlFor="website">Website</label>
            <input
              id="website"
              name="website"
              type="text"
              tabIndex={-1}
              autoComplete="off"
              value={values.website}
              onChange={(ev) => onChange('website', ev.target.value)}
            />
          </div>

          <div className="row">
            <button id="submit" className="primary" type="submit">
              Send
            </button>
            <button type="button" onClick={reset}>
              Reset
            </button>
          </div>
        </form>

        <VerdictLine
          verdict={state.verdict}
          score={state.score}
          answered={state.correct}
          flagged={state.flagged}
        />
        <p className="note" style={{ marginTop: 8 }}>
          traps fired:{' '}
          <span className="mono">{state.traps.length === 0 ? 'none' : state.traps.join(', ')}</span>
        </p>
      </div>

      <DetectorTable
        rules={state.rules}
        empty="fill the form in and send it"
        note={
          <>
            The traps are reported <strong>separately</strong>, never summed into one verdict,
            because which one fired is the only interesting fact here. A DOM scraper dies on the
            hidden field; an agent that perceives rendered pixels never sees it, and has to be
            caught by timing, order or rhythm instead — the fourth trap exists because the first
            three all missed a script that filled the form in order at a plausible pace. The time
            trap allows <code>{MIN_MS_PER_CHAR} ms</code> per typed character — about twice a fast
            touch-typist, so no person trips it. Scored on the server at this family&rsquo;s{' '}
            <em>calibrated</em> cut.
          </>
        }
      />

      <AgentPanel target="honeypot" />
    </ChallengeShell>
  );
}
