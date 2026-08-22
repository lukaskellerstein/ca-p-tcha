/**
 * RawTypingTrace[] -> TypingProfile (spec 03 §4.1).
 *
 * The pointer fitter's rule applies unchanged: everything emitted here is
 * *measured*. Nothing in this file encodes what human typing "should" look
 * like — the digraph multipliers are ratios of observed medians, and a typist
 * for whom common pairs are no faster fits 1.0 and generates accordingly.
 *
 * It lives in @pie/core, next to the pointer fitter and for the same reason: the
 * capture studio fits in the page and `npm run fit` fits on disk, and a second
 * in-browser implementation would let the two drift.
 */

import { dist, max, median, min, stddev } from '../kinematics/stats.js';
import { COMMON_DIGRAPHS, isCommonPair, type RawTypingTrace, type TypingProfile } from './profile.js';

/** Below this many keystrokes a profile describes an accident, not a typist. */
export const MIN_KEYSTROKES = 120;
export const RECOMMENDED_KEYSTROKES = 600;

export type TypingFitOptions = {
  profileId?: string;
  source?: 'capture' | 'synthetic-fixture';
  layoutHint?: string;
  commonPairs?: readonly string[];
};

export type TypingFitReport = { profile: TypingProfile; warnings: string[] };

/** Dwell and flight for one trace, with corrections separated out. */
export type TypingTraceFit = {
  dwells: number[];
  /** Flight times, paired with the two characters they sit between. */
  flights: { ms: number; prev: string; next: string }[];
  backspaces: number;
  characters: number;
};

export function fitTypingTrace(trace: RawTypingTrace): TypingTraceFit {
  const dwells: number[] = [];
  const flights: TypingTraceFit['flights'] = [];
  let backspaces = 0;

  for (const [i, k] of trace.keys.entries()) {
    const d = k.up - k.down;
    // A negative or absurd dwell means the recorder saw a repeat or a lost
    // keyup, not a hand. Dropping it is right; silently keeping it would drag
    // the fitted mean somewhere no key ever was.
    if (d > 0 && d < 2000) dwells.push(d);
    if (k.key === 'Backspace') backspaces++;
    if (i > 0) {
      const prev = trace.keys[i - 1];
      const gap = k.down - prev.up;
      if (gap >= 0 && gap < 10_000) {
        flights.push({ ms: gap, prev: prev.key, next: k.key });
      }
    }
  }

  return { dwells, flights, backspaces, characters: trace.meta.text.length };
}

export function fitTypingProfile(
  traces: readonly RawTypingTrace[],
  opts: TypingFitOptions = {},
): TypingProfile {
  return fitTypingProfileWithReport(traces, opts).profile;
}

export function fitTypingProfileWithReport(
  traces: readonly RawTypingTrace[],
  opts: TypingFitOptions = {},
): TypingFitReport {
  if (traces.length === 0) throw new Error('fitTypingProfile: no traces');

  const warnings: string[] = [];
  const pairs = opts.commonPairs ?? COMMON_DIGRAPHS;
  const fits = traces.map(fitTypingTrace);

  const dwells = fits.flatMap((f) => f.dwells);
  const flights = fits.flatMap((f) => f.flights);
  if (dwells.length === 0 || flights.length === 0) {
    throw new Error('fitTypingProfile: traces carry no usable dwell/flight pairs');
  }
  if (dwells.length < MIN_KEYSTROKES) {
    warnings.push(
      `only ${dwells.length} keystrokes (minimum ${MIN_KEYSTROKES}, recommended ` +
        `${RECOMMENDED_KEYSTROKES}); the flight distribution will be dominated by a few gaps`,
    );
  }

  // Burst pauses are the tail of the flight distribution, and they have to come
  // out before the body is fitted: leaving a 1.5 s "where was I" gap in with the
  // 90 ms ones inflates sigma until the generator's ordinary keystrokes are
  // visibly wrong. The cut is a robust one (median + 4 MADs) rather than
  // mean + k*sd, because the tail it is trying to find would otherwise define
  // the threshold meant to exclude it.
  const flightMs = flights.map((f) => f.ms);
  const medFlight = median(flightMs);
  const mad = median(flightMs.map((v) => Math.abs(v - medFlight))) || 1;
  const pauseCut = medFlight + 4 * 1.4826 * mad;

  const body = flights.filter((f) => f.ms <= pauseCut);
  const pauses = flights.filter((f) => f.ms > pauseCut);
  if (body.length < 8) {
    throw new Error('fitTypingProfile: too few ordinary flights after removing pauses');
  }

  const bodyMs = body.map((f) => f.ms);
  const common = body.filter((f) => isCommonPair(f.prev, f.next, pairs)).map((f) => f.ms);
  const rare = body.filter((f) => !isCommonPair(f.prev, f.next, pairs)).map((f) => f.ms);
  const baseline = median(bodyMs) || 1;

  // A ratio needs support on both sides. With too few common pairs — which is
  // exactly what a random-glyph CAPTCHA answer produces — the honest fit is
  // "no measurable difference", not a ratio computed from three samples.
  const enough = 12;
  const commonMul = common.length >= enough ? median(common) / baseline : 1;
  const rareMul = rare.length >= enough ? median(rare) / baseline : 1;
  if (common.length < enough) {
    warnings.push(
      `only ${common.length} common-digraph flights; the digraph effect is fitted as 1.0 ` +
        '(no measurable difference) rather than estimated from too little data',
    );
  }

  const startLatencies = traces
    .map((t) => t.meta.focus_to_first_key_ms)
    .filter((v) => Number.isFinite(v) && v >= 0);

  const characters = fits.reduce((n, f) => n + f.characters, 0);
  const backspaces = fits.reduce((n, f) => n + f.backspaces, 0);

  const profile: TypingProfile = {
    schema_version: '1.0',
    metadata: {
      profile_id: opts.profileId ?? `typing-${Date.now().toString(36)}`,
      captured_at: new Date().toISOString(),
      source: opts.source ?? 'capture',
      trace_count: traces.length,
      keystroke_count: dwells.length,
      layout_hint: opts.layoutHint ?? traces[0]?.meta.layout_hint ?? 'unknown',
      units: { time: 'ms' },
    },
    dwell_ms: {
      ...dist(dwells),
      min: Math.max(1, min(dwells)),
      max: max(dwells),
    },
    flight_ms: {
      ...dist(bodyMs),
      min: Math.max(0, min(bodyMs)),
      max: max(bodyMs),
    },
    digraph: {
      common_multiplier: round4(commonMul),
      rare_multiplier: round4(rareMul),
      common_pairs: [...pairs],
    },
    bursts: {
      pause_probability: round4(pauses.length / flights.length),
      pause_ms: pauses.length >= 3 ? dist(pauses.map((p) => p.ms)) : { mu: pauseCut, sigma: 0 },
    },
    corrections: { rate_per_char: characters > 0 ? round4(backspaces / characters) : 0 },
    start_latency_ms:
      startLatencies.length >= 2
        ? dist(startLatencies)
        : { mu: startLatencies[0] ?? 700, sigma: 0 },
  };

  if (profile.dwell_ms.sigma <= 0 || profile.flight_ms.sigma <= 0) {
    warnings.push(
      'a fitted sigma is zero — every key was held or spaced identically. That is a ' +
        'machine, not a typist; check what produced these traces before using the profile',
    );
  }

  return { profile, warnings };
}

/**
 * When is "no variance at all" proof rather than luck? (spec 03 §4.1)
 *
 * A physical fact about hands, not a scoring policy, which is why it lives here
 * beside `typingStats` rather than in any one detector: four families read it,
 * and a constant about what a hand can do must not drift into four versions.
 *
 * Measured against the fitted stand-in (dwell mu 86.5, sigma 24.5 ms), the
 * probability that a hand produces a dwell spread below 2 ms by chance is:
 *
 *   2 keystrokes   6.9e-2      far too likely to be evidence of anything
 *   3 keystrokes   7.3e-3
 *   4 keystrokes   8.3e-4      ~25x below the ~2% false-positive bar this
 *                              repo's detectors are tuned to
 *   6 keystrokes   1.4e-5
 *
 * So four is the floor, and the two conditions are ANDed — dwell AND flight —
 * which puts the joint risk near 1e-5. The floor mattered: at five, a quiz
 * answer of "nine" was one keystroke short and the negative control went
 * unflagged on 8 instances in 30.
 */
export const MECHANICAL_RHYTHM = { minKeystrokes: 4, maxSdMs: 2 } as const;

/** Did this key sequence have no timing variance a hand could produce? */
export function isMechanicalRhythm(stats: {
  keystrokes: number;
  dwell_sd_ms: number;
  flight_sd_ms: number;
}): boolean {
  return (
    stats.keystrokes >= MECHANICAL_RHYTHM.minKeystrokes &&
    stats.dwell_sd_ms < MECHANICAL_RHYTHM.maxSdMs &&
    stats.flight_sd_ms < MECHANICAL_RHYTHM.maxSdMs
  );
}

/**
 * Summary statistics of a delivered key sequence, for the closed-loop check.
 *
 * The same arithmetic the fitter uses, so "what we asked for" and "what the page
 * saw" are compared on one definition rather than two (§8.2's rule, applied to
 * keystrokes).
 */
export function typingStats(keys: readonly { key: string; down: number; up: number }[]): {
  dwell_mean_ms: number;
  dwell_sd_ms: number;
  flight_mean_ms: number;
  flight_sd_ms: number;
  keystrokes: number;
  total_ms: number;
} {
  const dwells: number[] = [];
  const flights: number[] = [];
  for (const [i, k] of keys.entries()) {
    dwells.push(k.up - k.down);
    if (i > 0) flights.push(k.down - keys[i - 1].up);
  }
  return {
    dwell_mean_ms: dwells.length ? dist(dwells).mu : 0,
    dwell_sd_ms: dwells.length > 1 ? stddev(dwells) : 0,
    flight_mean_ms: flights.length ? dist(flights).mu : 0,
    flight_sd_ms: flights.length > 1 ? stddev(flights) : 0,
    keystrokes: keys.length,
    total_ms: keys.length ? keys[keys.length - 1].up - keys[0].down : 0,
  };
}

function round4(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : 0;
}
