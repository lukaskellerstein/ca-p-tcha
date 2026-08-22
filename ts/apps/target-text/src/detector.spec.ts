/**
 * The distorted-text detector's own tests.
 *
 * This is also the first end-to-end check that the keystroke model of §4.1 does
 * what it claims: `roboticTyping` must be flagged and `generateTyping` from the
 * fitted stand-in profile must not. If those two land on the same side of the
 * cut, the typing model is decorative and every text family measures `fill()`.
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
import { evaluate, extractFeatures, REJECT_AT } from './detector.js';

/** A manifest as the page would have observed it. */
function asObserved(m: TypingManifest): KeyEvent[] {
  return m.keys.map((k) => ({ key: k.key, down: k.downMs, up: k.upMs }));
}

const PROFILE = fitTypingProfile(
  Array.from({ length: 24 }, (_, i) =>
    syntheticTyping('kotave', seedFrom('text-spec', i)),
  ),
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

    expect(state.score).toBeGreaterThanOrEqual(REJECT_AT);
    expect(state.flagged).toBe(true);
    const fired = state.rules.filter((r) => r.penalty > 0.5).map((r) => r.name);
    expect(fired).toContain('dwell_sd_ms');
    expect(fired).toContain('flight_sd_ms');
    expect(fired).toContain('first_key_latency_ms');
  });

  it('flags a value that appeared without keystrokes at all', () => {
    // `fill()` and paste both look like this, and it is decisive on its own.
    const keys = asObserved(generateTyping(PROFILE, 'kotave', seedFrom('text-paste', 1)));
    const state = evaluate(extractFeatures(keys, { firstKeyLatencyMs: 900, pasteLike: 1 }), true);
    expect(state.flagged).toBe(true);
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
