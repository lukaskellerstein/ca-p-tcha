/**
 * The keystroke model (spec 03 §4.1).
 *
 * The load-bearing test is the round trip, and it is the same test the pointer
 * model has to pass: fit a profile from the stand-in typist, generate from it,
 * re-fit the generated population, and land on the profile you started from.
 * "It returned an array of key events" is not evidence that anything works —
 * this repo's output is a distribution.
 *
 * The stand-in is a genuinely different model (key distance on a QWERTY board,
 * lognormal dwell) from the generator (fitted distributions, digraph
 * multipliers), so the round trip is a real test rather than `a === a`.
 */

import { describe, expect, it } from 'vitest';
import { seedFrom } from '../src/engine/prng.js';
import {
  fitTypingProfile,
  fitTypingProfileWithReport,
  isMechanicalRhythm,
  MECHANICAL_RHYTHM,
  typingStats,
} from '../src/typing/fit.js';
import { generateTyping, roboticTyping } from '../src/typing/generate.js';
import { syntheticTyping } from '../src/typing/synthetic.js';
import type { RawTypingTrace, TypingProfile } from '../src/typing/profile.js';

const PROMPTS = [
  'the harbour lantern',
  'crimson meadow river',
  'otter badger sparrow',
  'seventeen and three',
];

function population(n: number, label: string): RawTypingTrace[] {
  return Array.from({ length: n }, (_, i) =>
    syntheticTyping(PROMPTS[i % PROMPTS.length], seedFrom(label, i)),
  );
}

function generatedPopulation(profile: TypingProfile, n: number, label: string): RawTypingTrace[] {
  return Array.from({ length: n }, (_, i) => {
    const text = PROMPTS[i % PROMPTS.length];
    const m = generateTyping(profile, text, seedFrom(label, i));
    return {
      keys: m.keys.map((k) => ({ key: k.key, down: k.downMs, up: k.upMs })),
      meta: {
        text,
        focus_to_first_key_ms: m.keys[0]?.downMs ?? 0,
        layout_hint: 'generated',
      },
    };
  });
}

describe('typing profile', () => {
  it('fits dwell and flight from the stand-in typist', () => {
    const { profile, warnings } = fitTypingProfileWithReport(population(30, 'fit'), {
      profileId: 'typing-spec',
      source: 'synthetic-fixture',
    });

    expect(profile.metadata.source).toBe('synthetic-fixture');
    expect(profile.metadata.keystroke_count).toBeGreaterThan(400);
    expect(profile.dwell_ms.mu).toBeGreaterThan(40);
    expect(profile.dwell_ms.sigma).toBeGreaterThan(5);
    expect(profile.flight_ms.mu).toBeGreaterThan(30);
    expect(profile.flight_ms.sigma).toBeGreaterThan(5);
    expect(warnings.filter((w) => w.includes('sigma is zero'))).toEqual([]);
  });

  it('separates burst pauses from ordinary flights instead of inflating sigma', () => {
    const profile = fitTypingProfile(population(30, 'pauses'));
    // A 600 ms "where was I" gap left in with the 90 ms ones would drag the body
    // of the distribution somewhere no keystroke ever was.
    expect(profile.bursts.pause_probability).toBeGreaterThan(0);
    expect(profile.bursts.pause_probability).toBeLessThan(0.2);
    expect(profile.flight_ms.mu).toBeLessThan(300);
  });

  it('round-trips: generate from a fitted profile, re-fit, land on the source', () => {
    const source = fitTypingProfile(population(40, 'rt-source'), { profileId: 'rt' });
    const refit = fitTypingProfile(generatedPopulation(source, 40, 'rt-gen'), { profileId: 'rt2' });

    // Within a quarter of the source's own sigma on both central statistics —
    // the same shape of bound the pointer round trip uses (spec 01 §6.7).
    const dwellErr = Math.abs(refit.dwell_ms.mu - source.dwell_ms.mu) / source.dwell_ms.sigma;
    const flightErr = Math.abs(refit.flight_ms.mu - source.flight_ms.mu) / source.flight_ms.sigma;
    expect(dwellErr).toBeLessThan(0.25);
    expect(flightErr).toBeLessThan(0.25);

    // And the spread survives too: a generator that reproduced the mean with
    // half the variance would pass a mean-only check while being obviously
    // machine-like to any detector that looks at spread.
    expect(refit.dwell_ms.sigma / source.dwell_ms.sigma).toBeGreaterThan(0.6);
    expect(refit.dwell_ms.sigma / source.dwell_ms.sigma).toBeLessThan(1.6);
    expect(refit.flight_ms.sigma / source.flight_ms.sigma).toBeGreaterThan(0.6);
    expect(refit.flight_ms.sigma / source.flight_ms.sigma).toBeLessThan(1.6);
  });

  it('is deterministic in the seed, and different across seeds', () => {
    const profile = fitTypingProfile(population(20, 'det'));
    const a = generateTyping(profile, 'harbour', 'aa11bb22cc33dd44');
    const b = generateTyping(profile, 'harbour', 'aa11bb22cc33dd44');
    const c = generateTyping(profile, 'harbour', 'ff99ee88dd77cc66');

    expect(a.keys).toEqual(b.keys);
    expect(a.keys.map((k) => k.downMs)).not.toEqual(c.keys.map((k) => k.downMs));
  });

  it('types the text it was asked for, corrections cancelled out', () => {
    const profile = fitTypingProfile(population(20, 'text'));
    for (let i = 0; i < 20; i++) {
      const m = generateTyping(profile, 'harbour lantern', seedFrom('text', i));
      // Replay the key sequence into a buffer the way the field would receive it.
      let field = '';
      for (const k of m.keys) {
        if (k.key === 'Backspace') field = field.slice(0, -1);
        else field += k.key;
      }
      expect(field).toBe('harbour lantern');
    }
  });

  it('produces corrections at all — a solver never mistypes', () => {
    const profile = fitTypingProfile(population(30, 'corr'));
    expect(profile.corrections.rate_per_char).toBeGreaterThan(0);
    const backspaces = Array.from({ length: 40 }, (_, i) =>
      generateTyping(profile, 'harbour lantern', seedFrom('corr-gen', i)).keys.filter(
        (k) => k.key === 'Backspace',
      ).length,
    ).reduce((a, b) => a + b, 0);
    expect(backspaces).toBeGreaterThan(0);
  });

  it('makes the negative control obviously different from a draw', () => {
    const profile = fitTypingProfile(population(20, 'ctrl'));
    const human = typingStats(
      generateTyping(profile, 'harbour lantern', seedFrom('ctrl-h', 1)).keys.map((k) => ({
        key: k.key,
        down: k.downMs,
        up: k.upMs,
      })),
    );
    const robot = typingStats(
      roboticTyping('harbour lantern').keys.map((k) => ({
        key: k.key,
        down: k.downMs,
        up: k.upMs,
      })),
    );

    // Zero spread in both dwell and flight: that is what makes it catchable, and
    // a typing detector that cannot separate these two is measuring nothing.
    expect(robot.dwell_sd_ms).toBeCloseTo(0, 6);
    expect(robot.flight_sd_ms).toBeCloseTo(0, 6);
    expect(human.dwell_sd_ms).toBeGreaterThan(4);
    expect(human.flight_sd_ms).toBeGreaterThan(4);
  });

  it('calls zero variance mechanical only where a hand could not produce it', () => {
    // The floor is measured, not chosen: at 4 keystrokes a hand drawn from the
    // fitted profile produces a sub-2 ms dwell spread with probability ~8e-4,
    // about 25x below the ~2% false-positive bar these detectors are tuned to.
    // At 2 keystrokes it is ~7e-2, which is not evidence of anything.
    expect(MECHANICAL_RHYTHM.minKeystrokes).toBe(4);

    const robot = roboticTyping('nine').keys.map((k) => ({
      key: k.key,
      down: k.downMs,
      up: k.upMs,
    }));
    // A four-letter answer — "nine", "four" — is exactly the case that let the
    // quiz control through when the floor was five.
    expect(robot).toHaveLength(4);
    expect(isMechanicalRhythm(typingStats(robot))).toBe(true);

    // And a hand typing the same four letters is not caught by it, across a
    // population rather than one lucky draw.
    const profile = fitTypingProfile(population(20, 'rhythm'));
    let falsePositives = 0;
    for (let i = 0; i < 200; i++) {
      const m = generateTyping(profile, 'nine', seedFrom('rhythm-human', i));
      const keys = m.keys.map((k) => ({ key: k.key, down: k.downMs, up: k.upMs }));
      if (isMechanicalRhythm(typingStats(keys))) falsePositives++;
    }
    expect(falsePositives).toBe(0);

    // Too short to judge: three keystrokes must abstain, whatever they look like.
    expect(
      isMechanicalRhythm({ keystrokes: 3, dwell_sd_ms: 0, flight_sd_ms: 0 }),
    ).toBe(false);
  });

  it('refuses to invent a digraph effect it cannot measure', () => {
    // A six-glyph random string carries three or four common pairs at most. The
    // honest fit is 1.0 with a warning, not a ratio estimated from three samples.
    const { profile, warnings } = fitTypingProfileWithReport(
      Array.from({ length: 8 }, (_, i) => syntheticTyping('kotave', seedFrom('digraph', i))),
    );
    expect(profile.digraph.common_multiplier).toBe(1);
    expect(warnings.some((w) => w.includes('common-digraph'))).toBe(true);
  });
});
