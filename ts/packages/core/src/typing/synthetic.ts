/**
 * The stand-in typist (spec 03 §4.1, and §9's "no human baseline for typing").
 *
 * Its whole job is to be a *different model* from `generateTyping`, so that
 * fitting it and generating from the fit is a real round trip rather than
 * `a === a`. The pointer side does the same thing with `synthetic-human.ts`, for
 * the same reason.
 *
 * Where the generator draws flight from a fitted distribution and scales it by a
 * digraph multiplier, this draws it from the *physical distance between the two
 * keys on a QWERTY board* plus a hand-alternation bonus, and draws dwell
 * lognormally. Neither mechanism exists in the generator, so a profile fitted
 * from this and generated back can only match on the statistics both are
 * measured by.
 *
 * A profile fitted from this carries `source: 'synthetic-fixture'`, and every
 * report that uses it says so. It is not a human and must never be described as
 * one.
 */

import { Rng } from '../engine/prng.js';
import type { RawTypingTrace } from './profile.js';

/** QWERTY, as (row, column) with the usual row offsets. */
const ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const ROW_OFFSET = [0, 0.35, 0.85];
const DIGITS = '1234567890';

/** Which hand types a key, for the alternation bonus. */
const LEFT = new Set('qwertasdfgzxcvb12345');

type KeyPos = { row: number; col: number; hand: 'l' | 'r' };

const LAYOUT: Record<string, KeyPos> = (() => {
  const out: Record<string, KeyPos> = {};
  for (const [r, row] of ROWS.entries()) {
    for (const [c, ch] of [...row].entries()) {
      out[ch] = { row: r + 1, col: c + ROW_OFFSET[r], hand: LEFT.has(ch) ? 'l' : 'r' };
    }
  }
  for (const [c, ch] of [...DIGITS].entries()) {
    out[ch] = { row: 0, col: c, hand: LEFT.has(ch) ? 'l' : 'r' };
  }
  out[' '] = { row: 4, col: 4, hand: 'r' };
  return out;
})();

function posOf(ch: string): KeyPos {
  return LAYOUT[ch.toLowerCase()] ?? { row: 2, col: 5, hand: 'r' };
}

function keyDistance(a: string, b: string): number {
  const p = posOf(a);
  const q = posOf(b);
  return Math.hypot(p.row - q.row, p.col - q.col);
}

export type SyntheticTypistOptions = {
  /** Words-per-minute-ish speed scale. Lower is slower. */
  speed?: number;
  layoutHint?: string;
};

/**
 * One typing trace for `text`, as a stand-in hand would have produced it.
 *
 * Deterministic in `seed` — the fixture generator draws a population by varying
 * the seed, exactly as the pointer stand-in does.
 */
export function syntheticTyping(
  text: string,
  seed: string,
  opts: SyntheticTypistOptions = {},
): RawTypingTrace {
  const rng = new Rng(seed);
  const speed = opts.speed ?? 1;

  // Per-typist constants, drawn once per trace: two traces from the same hand
  // are more alike than two from different hands, and a fitter that never sees
  // that variation reports a sigma that is too small.
  const dwellMedian = rng.uniform(72, 104) / speed;
  const flightBase = rng.uniform(88, 132) / speed;

  const keys: { key: string; down: number; up: number }[] = [];
  // Read the challenge, then start typing.
  let t = Math.max(120, rng.gaussian(880, 260));
  const startLatency = t;
  let prev = '';

  const pushKey = (key: string): void => {
    // Lognormal dwell: right-skewed, never negative, and structurally unlike
    // the generator's truncated normal.
    const d = dwellMedian * Math.exp(rng.gaussian(0, 0.26));
    keys.push({ key, down: t, up: t + d });
    t += d;
  };

  for (const ch of text) {
    if (prev !== '') {
      const dist = keyDistance(prev, ch);
      const alternates = posOf(prev).hand !== posOf(ch).hand;
      // Distance costs time; alternating hands saves it. Both are properties of
      // the board, which is the point — the generator knows nothing about either.
      const base = flightBase * (0.62 + 0.16 * dist) * (alternates ? 0.82 : 1.06);
      const jitter = Math.exp(rng.gaussian(0, 0.22));
      const pause = rng.bool(0.035) ? Math.max(0, rng.gaussian(620, 240)) : 0;
      t += Math.max(8, base * jitter + pause);
    }

    // Mistype a neighbouring key now and then, then fix it.
    if (rng.bool(0.018)) {
      const row = ROWS[posOf(ch).row - 1] ?? ROWS[1];
      const wrong = row[Math.max(0, Math.min(row.length - 1, Math.round(posOf(ch).col) + 1))];
      if (wrong && wrong !== ch.toLowerCase()) {
        pushKey(wrong);
        t += flightBase * 1.4;
        pushKey('Backspace');
        t += flightBase * 1.2;
      }
    }

    pushKey(ch);
    prev = ch;
  }

  return {
    keys,
    meta: {
      text,
      focus_to_first_key_ms: startLatency,
      layout_hint: opts.layoutHint ?? 'qwerty-synthetic',
    },
  };
}

/** A population of stand-in traces over the given prompts, one seed each. */
export function syntheticTypingPopulation(
  prompts: readonly string[],
  seedFor: (i: number) => string,
  opts: SyntheticTypistOptions = {},
): RawTypingTrace[] {
  return prompts.map((text, i) => syntheticTyping(text, seedFor(i), opts));
}
