/**
 * The typing profile (spec 03 §4.1).
 *
 * WHY THIS IS NOT A `KinematicProfile`. A kinematic profile is a distribution
 * over a *path* — velocity, acceleration, jerk, curvature, control points. A
 * keystroke has no path. Folding typing into `GestureKind` would put an empty
 * geometry block and a meaningless `path_efficiency` into every typing profile,
 * and would let the schema accept a profile that describes nothing.
 *
 * So typing gets its own schema, its own fitter and its own generator, and the
 * only thing it shares with the pointer model is the seeded `Rng` — because the
 * reproducibility rule (§7) is about the repository, not about one gesture kind.
 *
 * Everything here is measured from capture. The two multipliers in `digraph` are
 * the one place where a *structural* claim about human typing is encoded — that
 * common letter pairs run faster than rare ones — and even those are fitted
 * rather than assumed: a typist for whom they do not differ fits 1.0 and the
 * generator then reproduces that.
 */

import type { Dist, DistMinMax } from '../types.js';

/** One key, as the page observed it. `down`/`up` are ms, page-relative. */
export type KeyEvent = { key: string; down: number; up: number };

/**
 * What the keystroke recorder produces.
 *
 * BIOMETRIC. Keystroke dynamics identify people at least as well as pointer
 * kinematics, so a raw trace lives in `data/raw/`, is gitignored, and never
 * leaves the machine that captured it (spec 03 §0). Only the fitted aggregate
 * below is publishable.
 */
export type RawTypingTrace = {
  keys: KeyEvent[];
  meta: {
    /** What was typed. Needed for the digraph fit, and the reason raw stays local. */
    text: string;
    /** Focus (or challenge-visible) to first keypress. A read-then-type latency. */
    focus_to_first_key_ms: number;
    layout_hint: string;
  };
};

export type TypingProfile = {
  schema_version: '1.0';
  metadata: {
    profile_id: string;
    captured_at: string;
    /**
     * `capture` = fitted from real recorded typing. `synthetic-fixture` = fitted
     * from the stand-in typist, which is not a human and must never be described
     * as one in a report.
     */
    source: 'capture' | 'synthetic-fixture';
    trace_count: number;
    keystroke_count: number;
    layout_hint: string;
    units: { time: 'ms' };
  };

  /** Press to release, one key. The most stable per-person statistic there is. */
  dwell_ms: DistMinMax;

  /** Release of one key to press of the next. Bursty, and the richer signal. */
  flight_ms: DistMinMax;

  digraph: {
    /** Multiplier on flight when the pair is a common one. Fitted; < 1 for a practised typist. */
    common_multiplier: number;
    /** Multiplier for everything else. */
    rare_multiplier: number;
    /** The pairs treated as common when fitting and generating. */
    common_pairs: string[];
  };

  /** The long gaps: thinking, looking back at the challenge, losing your place. */
  bursts: {
    pause_probability: number;
    pause_ms: Dist;
  };

  /**
   * Mistyped characters, immediately corrected with a backspace.
   *
   * A human corrects; a solver never does. Generating the correction (wrong
   * key, backspace, right key) leaves the final text identical, so this changes
   * how the field was filled and not what it contains.
   */
  corrections: { rate_per_char: number };

  /** Focus to first keypress — a human reads the challenge first. */
  start_latency_ms: Dist;
};

/**
 * English digraphs, by frequency.
 *
 * Used for both fitting and generation, and therefore shared rather than
 * duplicated: if the fitter measured the multiplier against one list and the
 * generator applied it against another, the round trip would pass against the
 * wrong baseline — the same class of bug §2 keeps the analyser in one place to
 * avoid.
 */
export const COMMON_DIGRAPHS: readonly string[] = [
  'th', 'he', 'in', 'er', 'an', 're', 'on', 'at', 'en', 'nd', 'ti', 'es', 'or',
  'te', 'of', 'ed', 'is', 'it', 'al', 'ar', 'st', 'to', 'nt', 'ng', 'se', 'ha',
  'as', 'ou', 'io', 'le', 've', 'co', 'me', 'de', 'hi', 'ri', 'ro', 'ic', 'ne',
  'ea', 'ra', 'ce', 'li', 'ch', 'll', 'be', 'ma', 'si', 'om', 'ur',
];

export function isCommonPair(a: string, b: string, pairs: readonly string[]): boolean {
  return pairs.includes(`${a}${b}`.toLowerCase());
}

/** The multiplier that applies to the flight between two characters. */
export function digraphMultiplier(profile: TypingProfile, prev: string, next: string): number {
  return isCommonPair(prev, next, profile.digraph.common_pairs)
    ? profile.digraph.common_multiplier
    : profile.digraph.rare_multiplier;
}
