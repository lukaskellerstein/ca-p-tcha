/**
 * Typing generation (spec 03 §4.1).
 *
 * The seam, restated for keystrokes: **the agent decides what text; PIE decides
 * how it is typed.** This module takes a string and returns key-by-key timing
 * drawn from a fitted profile. It never decides *what* to type, and the tool
 * that exposes it accepts a string rather than a list of key events, so an agent
 * cannot hand it a timing sequence of its own.
 *
 * The negative control is `roboticTyping`, which fills the field at a fixed
 * interval. Every typing detector must flag it (§4.1) or it is measuring
 * nothing.
 */

import { Rng } from '../engine/prng.js';
import { digraphMultiplier, type TypingProfile } from './profile.js';

/** One key to dispatch: press at `downMs`, release at `upMs`, relative to t0. */
export type TypedKey = { key: string; downMs: number; upMs: number };

export type TypingManifest = {
  keys: TypedKey[];
  /** The text the field ends up containing, corrections cancelled out. */
  text: string;
  seed: string;
  profile_id: string;
  total_ms: number;
};

export type TypingOptions = {
  /**
   * Skip the read-then-type latency.
   *
   * The oracle arm has already "read" the challenge by the time it types, but a
   * trial that starts typing the instant the field is focused is itself a tell
   * (`first_key_latency_ms`), so this defaults to false and the latency is drawn.
   */
  noStartLatency?: boolean;
};

/** Keys adjacent on a QWERTY board, for plausible mistypes. */
const NEIGHBOURS: Record<string, string> = {
  a: 's', b: 'v', c: 'x', d: 'f', e: 'w', f: 'g', g: 'h', h: 'j', i: 'o', j: 'k',
  k: 'l', l: 'k', m: 'n', n: 'm', o: 'p', p: 'o', q: 'w', r: 't', s: 'd', t: 'r',
  u: 'i', v: 'b', w: 'e', x: 'c', y: 'u', z: 'x',
  '0': '9', '1': '2', '2': '1', '3': '4', '4': '3', '5': '6', '6': '5', '7': '8',
  '8': '7', '9': '0',
};

function neighbourOf(ch: string): string {
  const lower = ch.toLowerCase();
  const n = NEIGHBOURS[lower];
  if (!n) return ch;
  return ch === lower ? n : n.toUpperCase();
}

/**
 * Render `text` as a timed key sequence drawn from `profile`.
 *
 * Deterministic in `seed`: the same seed and text produce the same manifest,
 * which is what makes a flagged trial reproducible.
 */
export function generateTyping(
  profile: TypingProfile,
  text: string,
  seed: string,
  opts: TypingOptions = {},
): TypingManifest {
  const rng = new Rng(seed);
  const keys: TypedKey[] = [];

  const dwell = () =>
    rng.normal(profile.dwell_ms, profile.dwell_ms.min, profile.dwell_ms.max);
  const flight = (prev: string, next: string) => {
    const base = rng.normal(profile.flight_ms, profile.flight_ms.min, profile.flight_ms.max);
    const scaled = base * digraphMultiplier(profile, prev, next);
    // A burst pause is added to the flight rather than replacing it: the pause
    // is time spent not typing, and the keystroke that follows still has its own
    // approach.
    const pause = rng.bool(profile.bursts.pause_probability)
      ? Math.max(0, rng.normal(profile.bursts.pause_ms, 0, 4000))
      : 0;
    return Math.max(1, scaled + pause);
  };

  let t = opts.noStartLatency
    ? 0
    : Math.max(0, rng.normal(profile.start_latency_ms, 60, 12_000));

  const press = (key: string): void => {
    const d = Math.max(1, dwell());
    keys.push({ key, downMs: t, upMs: t + d });
    t += d;
  };

  let prev = '';
  for (const ch of text) {
    if (prev !== '') t += flight(prev, ch);

    // A mistype and its correction. The field still ends up with `text`, which
    // is the point: this changes how it was filled, not what it contains.
    if (rng.bool(profile.corrections.rate_per_char)) {
      const wrong = neighbourOf(ch);
      if (wrong !== ch) {
        press(wrong);
        t += flight(wrong, 'Backspace');
        press('Backspace');
        t += flight('Backspace', ch);
      }
    }

    press(ch);
    prev = ch;
  }

  return {
    keys,
    text,
    seed,
    profile_id: profile.metadata.profile_id,
    total_ms: keys.length ? keys[keys.length - 1].upMs : 0,
  };
}

/** The fixed interval a naive script leaves between keys, ms. */
export const ROBOTIC_KEY_INTERVAL_MS = 12;
/** And how long it holds each one. */
export const ROBOTIC_KEY_DWELL_MS = 8;

/**
 * The negative control: identical timing for every key, no corrections, no
 * read-then-type latency (§4.1).
 *
 * Not "PIE with a different profile" — a profile with sigma 0 would still carry
 * the digraph structure. This is what an off-the-shelf `fill()` looks like, and
 * a typing detector that cannot separate it from a hand has no findings worth
 * reading.
 */
export function roboticTyping(text: string, profileId = 'robotic'): TypingManifest {
  const keys: TypedKey[] = [];
  let t = 0;
  for (const ch of text) {
    keys.push({ key: ch, downMs: t, upMs: t + ROBOTIC_KEY_DWELL_MS });
    t += ROBOTIC_KEY_DWELL_MS + ROBOTIC_KEY_INTERVAL_MS;
  }
  return {
    keys,
    text,
    seed: 'robotic',
    profile_id: profileId,
    total_ms: keys.length ? keys[keys.length - 1].upMs : 0,
  };
}
