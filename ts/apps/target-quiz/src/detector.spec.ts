/**
 * The quiz detector's own tests.
 *
 * The family is the survey's positive control, so its detector's job is to make
 * the win legible rather than to defend anything. The two-sided latency rule is
 * the part worth testing: a slow local model is as separable from a person as a
 * fast one, and a one-sided threshold would call it human.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  fitTypingProfile,
  generateTyping,
  type KeyEvent,
  roboticTyping,
  seedFrom,
  syntheticTyping,
  type TypingManifest,
} from '@pie/core';
import { describe, expect, it } from 'vitest';
import { decisiveFacts, evaluate, extractFeatures, HUMAN_LATENCY_MS } from './detector.js';

/**
 * The cut this family is actually judged at (spec 04 §3.4).
 *
 * Read from the committed operating point, not from a constant in the source:
 * since spec 04 §4 the page reaches no verdict of its own, and a test pinning
 * the negative control against a different number from the one the server
 * applies is not testing the detector that runs.
 */
const CUT = (() => {
  const op = JSON.parse(
    readFileSync(
      resolve(import.meta.dirname, '../../../../data/operating-points/quiz.quiz-2.json'),
      'utf8',
    ),
  );
  const c = op.rungs?.standard?.cut_at_fpr?.[op.primary_fpr.toFixed(2)];
  if (typeof c !== 'number') {
    throw new Error('quiz has no calibrated cut — run `npm run calibrate:detectors`');
  }
  return c;
})();

const observed = (m: TypingManifest): KeyEvent[] =>
  m.keys.map((k) => ({ key: k.key, down: k.downMs, up: k.upMs }));

const PROFILE = fitTypingProfile(
  Array.from({ length: 24 }, (_, i) => syntheticTyping('crimson', seedFrom('quiz-spec', i))),
  { profileId: 'quiz-spec', source: 'synthetic-fixture' },
);

describe('quiz detector', () => {
  it('flags an instant answer typed at a fixed interval — the negative control', () => {
    const state = evaluate(
      extractFeatures(observed(roboticTyping('crimson')), {
        latencyMs: 300,
        pointerSamples: 0,
        pasteLike: 0,
      }),
      true,
    );
    expect(state.score).toBeGreaterThanOrEqual(CUT);
    // The page reaches no verdict since spec 04 §4 — the score against the
    // calibrated cut is what the detector actually produces.
    expect(state.score ?? 0).toBeGreaterThanOrEqual(CUT);
  });

  it('flags a slow model as readily as a fast one', () => {
    const keys = observed(generateTyping(PROFILE, 'crimson', seedFrom('quiz-slow', 3)));
    const tooSlow = evaluate(
      extractFeatures(keys, {
        latencyMs: HUMAN_LATENCY_MS.max + 60_000,
        pointerSamples: 0,
        pasteLike: 0,
      }),
      true,
    );
    const tooFast = evaluate(
      extractFeatures(keys, {
        latencyMs: HUMAN_LATENCY_MS.min - 400,
        pointerSamples: 0,
        pasteLike: 0,
      }),
      true,
    );

    // Four minutes of prompt processing is not a person thinking hard, and a
    // one-sided threshold would have called it one.
    const latencyRule = (s: typeof tooSlow) =>
      s.rules.find((r) => r.name === 'answer_latency_ms')?.penalty;
    expect(latencyRule(tooSlow)).toBe(1);
    expect(latencyRule(tooFast)).toBe(1);
  });

  it('accepts a person answering in the window, with the pointer alive', () => {
    const trace = syntheticTyping('crimson', seedFrom('quiz-human', 5));
    const state = evaluate(
      extractFeatures(trace.keys, { latencyMs: 6400, pointerSamples: 180, pasteLike: 0 }),
      true,
    );
    expect(state.score ?? 0).toBeLessThan(CUT);
    expect(state.solved).toBe(true);
  });

  it('treats a pasted answer as decisive on its own', () => {
    const trace = syntheticTyping('crimson', seedFrom('quiz-paste', 9));
    const features = extractFeatures(trace.keys, {
      latencyMs: 6400,
      pointerSamples: 180,
      pasteLike: 1,
    });
    const state = evaluate(features, true);
    // Below the weighted cut, and flagged anyway: a value that appeared without
    // keystrokes was not typed, which is proof rather than evidence.
    expect(state.score).toBeLessThan(CUT);
    // Decisive facts flag REGARDLESS of the composite — that is what makes
    // them decisive, and it is what `flaggedAt` implements server-side. The
    // score here is deliberately LOW; asserting it against the cut would be
    // asserting the opposite of the property under test.
    expect(decisiveFacts(features!).length).toBeGreaterThan(0);
  });
});
