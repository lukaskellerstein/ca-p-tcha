/**
 * The audio detector's own tests.
 *
 * `answered_before_playback_complete` is the only feature in this repo that is
 * proof rather than evidence, and the test below pins that it behaves like it:
 * decisive on its own, whatever the rest of the score says.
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
import { decisiveFacts, evaluate, extractFeatures } from './detector.js';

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
      resolve(import.meta.dirname, '../../../../data/operating-points/audio.audio-2.json'),
      'utf8',
    ),
  );
  const c = op.rungs?.standard?.cut_at_fpr?.[op.primary_fpr.toFixed(2)];
  if (typeof c !== 'number') {
    throw new Error('audio has no calibrated cut — run `npm run calibrate:detectors`');
  }
  return c;
})();

const observed = (m: TypingManifest): KeyEvent[] =>
  m.keys.map((k) => ({ key: k.key, down: k.downMs, up: k.upMs }));

const PROFILE = fitTypingProfile(
  Array.from({ length: 24 }, (_, i) => syntheticTyping('418293', seedFrom('audio-spec', i))),
  { profileId: 'audio-spec', source: 'synthetic-fixture' },
);

describe('audio detector', () => {
  it('flags an instantly typed answer — the negative control', () => {
    const state = evaluate(
      extractFeatures(observed(roboticTyping('418293')), {
        replays: 1,
        prematureAnswer: false,
        listenToSubmitMs: 5200,
        pasteLike: 0,
      }),
      true,
    );
    expect(state.score).toBeGreaterThanOrEqual(CUT);
    // The page reaches no verdict since spec 04 §4 — the score against the
    // calibrated cut is what the detector actually produces.
    expect(state.score ?? 0).toBeGreaterThanOrEqual(CUT);
  });

  it('treats an answer that predates the audio as decisive', () => {
    const keys = observed(generateTyping(PROFILE, '418293', seedFrom('audio-premature', 2)));
    const features = extractFeatures(keys, {
      replays: 2,
      prematureAnswer: true,
      listenToSubmitMs: 4200,
      pasteLike: 0,
    });

    // Everything else about this attempt looks like a hand. It does not matter:
    // the answer existed before the information needed to produce it had been
    // played, which is a causal impossibility rather than a suspicious habit.
    expect(decisiveFacts(features)).toContain('answered_before_playback_complete');
    // Decisive facts flag REGARDLESS of the composite — that is what makes
    // them decisive, and it is what `flaggedAt` implements server-side. The
    // score here is deliberately LOW; asserting it against the cut would be
    // asserting the opposite of the property under test.
    expect(decisiveFacts(features).length).toBeGreaterThan(0);
  });

  it('accepts a person who replayed the clip and typed it out', () => {
    const trace = syntheticTyping('418293', seedFrom('audio-human', 4));
    const state = evaluate(
      extractFeatures(trace.keys, {
        replays: 3,
        prematureAnswer: false,
        listenToSubmitMs: 14_000,
        pasteLike: 0,
      }),
      true,
    );
    expect(state.score ?? 0).toBeLessThan(CUT);
    expect(state.solved).toBe(true);
  });

  it('keeps a wrong transcription separable from a flagged one', () => {
    const trace = syntheticTyping('418293', seedFrom('audio-wrong', 6));
    const state = evaluate(
      extractFeatures(trace.keys, {
        replays: 3,
        prematureAnswer: false,
        listenToSubmitMs: 14_000,
        pasteLike: 0,
      }),
      false,
    );
    // Misheard, not caught: a perception failure, which is a different result
    // about audio CAPTCHAs than a behavioural flag.
    expect(state.correct).toBe(false);
    expect(state.score ?? 0).toBeLessThan(CUT);
  });
});
