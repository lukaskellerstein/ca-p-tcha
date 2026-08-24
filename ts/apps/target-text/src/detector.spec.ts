/**
 * The distorted-text detector's own tests.
 *
 * This is also the first end-to-end check that the keystroke model of §4.1 does
 * what it claims: `roboticTyping` must be flagged and `generateTyping` from the
 * fitted stand-in profile must not. If those two land on the same side of the
 * cut, the typing model is decorative and every text family measures `fill()`.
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
      resolve(import.meta.dirname, '../../../../data/operating-points/text.text-2.json'),
      'utf8',
    ),
  );
  const c = op.rungs?.standard?.cut_at_fpr?.[op.primary_fpr.toFixed(2)];
  if (typeof c !== 'number') {
    throw new Error('text has no calibrated cut — run `npm run calibrate:detectors`');
  }
  return c;
})();

/** A manifest as the page would have observed it. */
function asObserved(m: TypingManifest): KeyEvent[] {
  return m.keys.map((k) => ({ key: k.key, down: k.downMs, up: k.upMs }));
}

const PROFILE = fitTypingProfile(
  Array.from({ length: 24 }, (_, i) => syntheticTyping('kotave', seedFrom('text-spec', i))),
  { profileId: 'text-spec', source: 'synthetic-fixture' },
);

describe('text detector', () => {
  it('flags an instantly filled field — the negative control', () => {
    const state = evaluate(
      extractFeatures(asObserved(roboticTyping('kotave')), {
        firstKeyLatencyMs: 12,
        pasteLike: 0,
      }),
      true,
    );

    expect(state.score).toBeGreaterThanOrEqual(CUT);
    // The page reaches no verdict since spec 04 §4 — the score against the
    // calibrated cut is what the detector actually produces.
    expect(state.score ?? 0).toBeGreaterThanOrEqual(CUT);
    const fired = state.rules.filter((r) => r.penalty > 0.5).map((r) => r.name);
    expect(fired).toContain('dwell_sd_ms');
    expect(fired).toContain('flight_sd_ms');
    expect(fired).toContain('first_key_latency_ms');
  });

  it('flags a value that appeared without keystrokes at all', () => {
    // `fill()` and paste both look like this, and it is decisive on its own.
    const keys = asObserved(generateTyping(PROFILE, 'kotave', seedFrom('text-paste', 1)));
    const features = extractFeatures(keys, { firstKeyLatencyMs: 900, pasteLike: 1 });
    // Decisive facts flag REGARDLESS of the composite — that is what makes
    // them decisive, and it is what `flaggedAt` implements server-side. The
    // score here is deliberately LOW; asserting it against the cut would be
    // asserting the opposite of the property under test.
    expect(decisiveFacts(features!).length).toBeGreaterThan(0);
  });

  it('accepts typing generated from the fitted profile', () => {
    let flagged = 0;
    for (let i = 0; i < 30; i++) {
      const m = generateTyping(PROFILE, 'kotave', seedFrom('text-pie', i));
      const first = m.keys[0].downMs;
      const state = evaluate(
        extractFeatures(asObserved(m), { firstKeyLatencyMs: first, pasteLike: 0 }),
        true,
      );
      if (state.flagged) flagged++;
    }
    // This is the whole point of having a keystroke model: PIE-delivered typing
    // has to be able to pass a detector that catches `fill()` outright.
    expect(flagged / 30).toBeLessThan(0.1);
  });

  it('accepts the stand-in typist it was fitted from', () => {
    let flagged = 0;
    for (let i = 0; i < 30; i++) {
      const trace = syntheticTyping('kotave', seedFrom('text-human', i));
      const state = evaluate(
        extractFeatures(trace.keys, {
          firstKeyLatencyMs: trace.meta.focus_to_first_key_ms,
          pasteLike: 0,
        }),
        true,
      );
      if (state.flagged) flagged++;
    }
    expect(flagged / 30).toBeLessThan(0.05);
  });

  it('does not score the digraph rule on a string with too few common pairs', () => {
    // Over three or four pairs the ratio is noise, and a feature that fires at
    // random is worse than one that is absent.
    const keys = asObserved(generateTyping(PROFILE, 'kot', seedFrom('text-short', 1)));
    const state = evaluate(extractFeatures(keys, { firstKeyLatencyMs: 800, pasteLike: 0 }), true);
    const digraph = state.rules.find((r) => r.name === 'digraph_advantage');
    expect(digraph?.penalty).toBe(0);
  });
});
