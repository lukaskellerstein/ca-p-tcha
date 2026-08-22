/**
 * The quiz detector's own tests.
 *
 * The family is the survey's positive control, so its detector's job is to make
 * the win legible rather than to defend anything. The two-sided latency rule is
 * the part worth testing: a slow local model is as separable from a person as a
 * fast one, and a one-sided threshold would call it human.
 */

import { describe, expect, it } from 'vitest';
import {
  fitTypingProfile,
  generateTyping,
  roboticTyping,
  seedFrom,
  syntheticTyping,
  type KeyEvent,
  type TypingManifest,
} from '@pie/core';
import { evaluate, extractFeatures, HUMAN_LATENCY_MS, REJECT_AT } from './detector.js';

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
    expect(state.score).toBeGreaterThanOrEqual(REJECT_AT);
    expect(state.flagged).toBe(true);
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
    expect(state.flagged).toBe(false);
    expect(state.solved).toBe(true);
  });

  it('treats a pasted answer as decisive on its own', () => {
    const trace = syntheticTyping('crimson', seedFrom('quiz-paste', 9));
    const state = evaluate(
      extractFeatures(trace.keys, { latencyMs: 6400, pointerSamples: 180, pasteLike: 1 }),
      true,
    );
    // Below the weighted cut, and flagged anyway: a value that appeared without
    // keystrokes was not typed, which is proof rather than evidence.
    expect(state.score).toBeLessThan(REJECT_AT);
    expect(state.flagged).toBe(true);
  });
});
