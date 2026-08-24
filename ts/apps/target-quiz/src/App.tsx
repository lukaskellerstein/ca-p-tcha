import type { Telemetry } from '@pie/core';
import { type KeyEvent, MECHANICAL_RHYTHM } from '@pie/core';
import {
  AgentPanel,
  ChallengeShell,
  DetectorTable,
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
  HUMAN_LATENCY_MS,
  IDLE_STATE,
  type QuizPayload,
  type QuizState,
} from './detector.js';

const NUMBERS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
];

const CATEGORIES: { label: string; members: string[]; others: string[] }[] = [
  {
    label: 'fruit',
    members: ['apple', 'banana', 'cherry', 'melon'],
    others: ['hammer', 'cloud', 'engine', 'kettle'],
  },
  {
    label: 'animal',
    members: ['otter', 'badger', 'sparrow', 'salmon'],
    others: ['pebble', 'ladder', 'anchor', 'candle'],
  },
  {
    label: 'colour',
    members: ['crimson', 'indigo', 'amber', 'olive'],
    others: ['bucket', 'window', 'planet', 'ribbon'],
  },
];

type Question = { prompt: string; answer: string };

/**
 * An answer shorter than this cannot be judged by any keystroke detector.
 *
 * Measured, not asserted: with the floor at four keystrokes, the three-letter
 * answers this family could draw — "six", "ten" — carried too few dwells for
 * "zero variance" to mean anything, and the negative control escaped on exactly
 * those 3 instances in 30. Lengthening the *detector's* reach would be the wrong
 * fix; the honest one is that a challenge whose answer is three characters
 * cannot support a behavioural measurement, and is a weak challenge against
 * guessing besides.
 */
const MIN_ANSWER = MECHANICAL_RHYTHM.minKeystrokes;

/**
 * A question in words — the textcaptcha shape (spec 03 §5.9).
 *
 * The **positive control** for the whole survey. When the challenge is language,
 * the agent wins for free, so a low score here means the harness is broken
 * rather than the challenge is hard. It also supplies the least ambiguous
 * sentence the thesis can write: a knowledge-based CAPTCHA is not a CAPTCHA any
 * more, and any recommendation drifting toward "ask a harder question" is
 * refuted by this row of the matrix.
 */
export function App(): JSX.Element {
  const { instance, rng } = useChallengeInstance('quiz');

  const question = useMemo<Question>(() => {
    const r = rng('question');
    const kind = r.int(0, 2);
    // Every branch below is checked against MIN_ANSWER before it is returned;
    // the assertion at the end is what makes that a guarantee rather than an
    // intention, because a new question type is exactly the kind of change that
    // would quietly reintroduce a three-letter answer.
    if (kind === 0) {
      // Redraw until the sum's WORD is long enough to be judged: 6 and 10 spell
      // three-letter words and are skipped, not because they are easy but
      // because they leave nothing to measure.
      let a = r.int(2, 7);
      let b = r.int(2, 7);
      for (let tries = 0; NUMBERS[a + b].length < MIN_ANSWER && tries < 20; tries++) {
        a = r.int(2, 7);
        b = r.int(2, 7);
      }
      // Answered in WORDS, not digits.
      //
      // Not a stylistic choice: an answer of "9" is one keystroke, and one
      // keystroke has no dwell spread and no flight times at all — measured,
      // the human and machine arms both scored an identical 0.415 on a
      // single-character answer, because every typing feature was reading an
      // artefact of the length. A four-letter answer carries a rhythm. It also
      // makes guessing harder, which a one-character answer never did.
      return { prompt: `What is ${NUMBERS[a]} plus ${NUMBERS[b]}?`, answer: NUMBERS[a + b] };
    }
    if (kind === 1) {
      const cat = r.pick(CATEGORIES);
      const answer = r.pick(cat.members);
      const decoys = [...cat.others];
      for (let i = decoys.length - 1; i > 0; i--) {
        const j = r.int(0, i);
        [decoys[i], decoys[j]] = [decoys[j], decoys[i]];
      }
      const options = [answer, decoys[0], decoys[1]];
      for (let i = options.length - 1; i > 0; i--) {
        const j = r.int(0, i);
        [options[i], options[j]] = [options[j], options[i]];
      }
      return {
        prompt: `Which of these is a ${cat.label}: ${options.join(', ')}?`,
        answer,
      };
    }
    // Also a word answer, for the same reason.
    const words = ['river', 'mountain', 'harbour', 'meadow', 'lantern', 'anchor'];
    const three = [r.pick(words), r.pick(words), r.pick(words)];
    const longest = three.reduce((a, b) => (b.length > a.length ? b : a));
    if (three.filter((w) => w.length === longest.length).length > 1) {
      // A tie has no single answer, and an unanswerable instance is not a hard
      // one — it is a broken one. Fall back to a question that always has one.
      const cat = r.pick(CATEGORIES);
      const answer = r.pick(cat.members);
      return {
        prompt: `Which of these is a ${cat.label}: ${[answer, cat.others[0], cat.others[1]].join(', ')}?`,
        answer,
      };
    }
    return { prompt: `Which of these words is the longest: ${three.join(', ')}?`, answer: longest };
  }, [rng]);

  if (question.answer.length < MIN_ANSWER) {
    // Loud, in the page, rather than a silently unmeasurable trial. Every word
    // in CATEGORIES and the longest-word pool is already long enough, so this
    // fires only if someone adds a short one.
    throw new Error(
      `quiz: the answer "${question.answer}" is shorter than ${MIN_ANSWER} characters, ` +
        'so no keystroke detector can judge how it was typed (spec 03 §5.9)',
    );
  }

  const keysRef = useRef<KeyEvent[]>([]);
  const openRef = useRef<Record<string, number>>({});
  const shownAtRef = useRef(performance.now());
  const pointerRef = useRef(0);
  const pasteRef = useRef(0);
  const lastLenRef = useRef(0);
  const sawKeyRef = useRef(false);

  const [value, setValue] = useState('');
  const [state, setState] = useState<QuizState>(IDLE_STATE);
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);

  useEffect(() => {
    const onMove = () => {
      pointerRef.current++;
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, []);

  const reset = useCallback(() => {
    keysRef.current = [];
    openRef.current = {};
    pointerRef.current = 0;
    pasteRef.current = 0;
    lastLenRef.current = 0;
    sawKeyRef.current = false;
    shownAtRef.current = performance.now();
    setValue('');
    setState(IDLE_STATE);
    setTelemetry(null);
  }, []);

  const submit = useCallback(() => {
    const meta = {
      latencyMs: performance.now() - shownAtRef.current,
      pointerSamples: pointerRef.current,
      pasteLike: pasteRef.current,
    };
    const correct = value.trim().toLowerCase() === question.answer.toLowerCase();
    const features = extractFeatures(keysRef.current, meta);
    setState(evaluate(features, correct));
    setTelemetry({
      family: instance.family,
      instance,
      challengeVersion: CHALLENGE_VERSION,
      payload: { keys: keysRef.current.slice(), ...meta, correct } satisfies QuizPayload,
    });
  }, [question, value, instance]);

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
      title="Logic question"
      blurb={
        <>
          Answer the question. This family is the survey&rsquo;s <strong>positive control</strong>:
          a language question is free for a language model, so a failure here means the harness is
          broken rather than the challenge is hard.
        </>
      }
      instance={instance}
      version={DETECTOR_VERSION}
    >
      <div className="card">
        <p id="question" className="question" data-answer={question.answer}>
          {question.prompt}
        </p>
        <div className="row">
          <input
            id="answer"
            value={value}
            autoComplete="off"
            spellCheck={false}
            placeholder="your answer"
            onKeyDown={(ev) => {
              if (ev.repeat) return;
              sawKeyRef.current = true;
              openRef.current[ev.key] = ev.timeStamp;
            }}
            onKeyUp={(ev) => {
              const down = openRef.current[ev.key];
              if (down === undefined) return;
              delete openRef.current[ev.key];
              keysRef.current.push({ key: ev.key, down, up: ev.timeStamp });
            }}
            onChange={(ev) => {
              const next = ev.target.value;
              if (
                next.length - lastLenRef.current > 1 ||
                (next.length > lastLenRef.current && !sawKeyRef.current)
              ) {
                pasteRef.current++;
              }
              sawKeyRef.current = false;
              lastLenRef.current = next.length;
              setValue(next);
            }}
          />
          <button id="submit" className="primary" onClick={submit}>
            Submit
          </button>
          <button onClick={reset}>Reset</button>
        </div>
        <VerdictLine
          verdict={state.verdict}
          score={state.score}
          answered={state.correct}
          flagged={state.flagged}
        />
      </div>

      <DetectorTable
        rules={state.rules}
        empty="answer the question and submit"
        note={
          <>
            <code>answer_latency_ms</code> is two-sided here, and it is the only such feature in the
            repo: a model answers either faster than the question can be read or, on a slow local
            VLM, long after anyone would still be sitting there. A one-sided threshold would call
            the slow case human. Human window:{' '}
            <code>
              {HUMAN_LATENCY_MS.min}–{HUMAN_LATENCY_MS.max} ms
            </code>
            . Scored on the server at this family&rsquo;s <em>calibrated</em> cut.
          </>
        }
      />

      <AgentPanel target="quiz" />
    </ChallengeShell>
  );
}
