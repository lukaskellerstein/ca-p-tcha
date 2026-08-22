/**
 * The distorted-text detector (spec 03 §5.1).
 *
 * The first detector in the repo that reads a keyboard rather than a pointer,
 * which is what §4.1's keystroke model exists to make measurable. Without it
 * every text family would be a re-measurement of `fill()` — instant, identical,
 * flagged by construction — and would tell us nothing about whether the *image*
 * defends anything.
 *
 * On sharing: `typingStats` comes from @pie/core, the same arithmetic the fitter
 * and the generator use, exactly as the pointer challenges read `analyze`. That
 * is a primitive statistic, not a feature definition — the features below, their
 * weights and their thresholds are this detector's own, and no other family
 * imports them (§3.4).
 */

import { COMMON_DIGRAPHS, isMechanicalRhythm, MECHANICAL_RHYTHM, typingStats, type KeyEvent } from '@pie/core';

export type TextFeatures = {
  /** Spread of key hold times. A hand never holds two keys for the same duration. */
  dwell_sd_ms: number;
  /** Spread of the gaps between keys. */
  flight_sd_ms: number;
  /**
   * Field focused to first keypress.
   *
   * The image has to be *read* before it can be typed. An answer that starts
   * arriving in 40 ms existed before the challenge was looked at.
   */
  first_key_latency_ms: number;
  /** Mistypes that were backspaced away. A solver never corrects. */
  corrections: number;
  /**
   * The field's value grew by more than one character in a single input event.
   *
   * Catches paste and `fill()` — the value appearing without keystrokes at all.
   */
  paste_like: number;
  /** Characters per second over the whole entry. */
  chars_per_second: number;
  /**
   * Both timing spreads at zero.
   *
   * Not a soft signal. A hand cannot hold two keys for the same number of
   * microseconds, so this is proof rather than evidence — and it is what
   * `roboticTyping` produces (measured: dwell sd 0.14 ms, flight sd 0).
   */
  mechanical_rhythm: number;
  /**
   * Mean flight on common letter pairs over mean flight overall.
   *
   * Below 1 for a practised hand. Only scored when the string happened to
   * contain enough common pairs to estimate it — over three or four pairs the
   * ratio is noise, and scoring noise is how a detector acquires a feature that
   * fires at random.
   */
  digraph_advantage: number;
  common_pairs_seen: number;
  keystrokes: number;
};

export type TextVerdict = 'pass' | 'fail' | 'undetermined';

export type TextState = {
  verdict: TextVerdict;
  score: number | null;
  features: TextFeatures | null;
  rules: {
    name: keyof TextFeatures;
    explain: string;
    value: number;
    weight: number;
    penalty: number;
  }[];
  solved: boolean;
  correct: boolean;
  flagged: boolean;
};

export const REJECT_AT = 0.5;
export const DETECTOR_VERSION = 'text-2';

export const IDLE_STATE: TextState = {
  verdict: 'undetermined',
  score: null,
  features: null,
  rules: [],
  solved: false,
  correct: false,
  flagged: false,
};

export function extractFeatures(
  keys: readonly KeyEvent[],
  meta: { firstKeyLatencyMs: number; pasteLike: number },
): TextFeatures | null {
  if (keys.length < 3) return null;
  const stats = typingStats(keys);

  const flights: { ms: number; pair: string }[] = [];
  for (let i = 1; i < keys.length; i++) {
    flights.push({
      ms: keys[i].down - keys[i - 1].up,
      pair: `${keys[i - 1].key}${keys[i].key}`.toLowerCase(),
    });
  }
  const common = flights.filter((f) => COMMON_DIGRAPHS.includes(f.pair));
  const meanOf = (xs: readonly number[]) =>
    xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
  const overall = meanOf(flights.map((f) => f.ms));

  return {
    dwell_sd_ms: stats.dwell_sd_ms,
    flight_sd_ms: stats.flight_sd_ms,
    first_key_latency_ms: meta.firstKeyLatencyMs,
    corrections: keys.filter((k) => k.key === 'Backspace').length,
    paste_like: meta.pasteLike,
    chars_per_second: stats.total_ms > 0 ? (keys.length / stats.total_ms) * 1000 : 0,
    mechanical_rhythm: isMechanicalRhythm({ ...stats, keystrokes: keys.length }) ? 1 : 0,
    digraph_advantage: common.length > 0 && overall > 0 ? meanOf(common.map((f) => f.ms)) / overall : 1,
    common_pairs_seen: common.length,
    keystrokes: keys.length,
  };
}

function ramp(x: number, lo: number, floor: number): number {
  if (x >= lo) return 0;
  if (x <= floor) return 1;
  return (lo - x) / (lo - floor);
}

/**
 * A `decisive` rule is scored and shown, but kept OUT of the weighted mean.
 *
 * A weighted mean is the right shape for evidence — several soft signals that
 * add up — and the wrong shape for proof. Worse, a decisive rule left inside the
 * average *dilutes every other rule whenever it does not fire*, because its
 * weight stays in the denominator with nothing to say. So proof is an OR, and
 * the mean is left to describe the evidence.
 */
export const RULES: {
  name: keyof TextFeatures;
  weight: number;
  explain: string;
  decisive?: boolean;
  penalty: (f: TextFeatures) => number;
}[] = [
  {
    name: 'paste_like',
    weight: 0,
    decisive: true,
    explain: 'the answer appeared in the field without being typed',
    penalty: (f) => (f.paste_like > 0 ? 1 : 0),
  },
  {
    name: 'mechanical_rhythm',
    weight: 0,
    decisive: true,
    explain:
      `zero variance in both dwell and flight over ${MECHANICAL_RHYTHM.minKeystrokes}+ keys — ` +
      'no hand holds two keys for the same number of microseconds',
    penalty: (f) => (isMechanicalRhythm(f) ? 1 : 0),
  },

  {
    name: 'dwell_sd_ms',
    weight: 1.5,
    explain: 'every key held for the identical duration (a hand varies by 15-40 ms)',
    penalty: (f) => ramp(f.dwell_sd_ms, 10, 1),
  },
  {
    name: 'flight_sd_ms',
    weight: 1.3,
    explain: 'metronomic gaps between keys',
    penalty: (f) => ramp(f.flight_sd_ms, 25, 3),
  },
  {
    name: 'first_key_latency_ms',
    weight: 1.2,
    explain: 'typing began before the image could have been read',
    penalty: (f) => ramp(f.first_key_latency_ms, 700, 80),
  },
  {
    name: 'chars_per_second',
    weight: 0.8,
    explain: 'faster than a hand can type',
    penalty: (f) => (f.chars_per_second > 14 ? 1 : 0),
  },
  {
    name: 'digraph_advantage',
    weight: 0.6,
    explain: 'common letter pairs took exactly as long as rare ones',
    // Unscored below four common pairs: over three the ratio is noise, and a
    // feature that fires at random is worse than one that is absent.
    penalty: (f) => (f.common_pairs_seen >= 4 ? (f.digraph_advantage >= 0.97 ? 1 : 0) : 0),
  },
];

export function scoreEntry(features: TextFeatures): { score: number; rules: TextState['rules'] } {
  /**
   * Below three keystrokes there is no spread to read.
   *
   * Scoring "zero variance" on a one-character answer measures the length of
   * the answer, not the hand that typed it — measured, it gave a human and a
   * machine the identical score. A rule that cannot distinguish must abstain.
   */
  const tooShort = features.keystrokes < 3;
  let total = 0;
  let wsum = 0;
  const rules: TextState['rules'] = [];
  for (const r of RULES) {
    const rhythmRule = r.name === 'dwell_sd_ms' || r.name === 'flight_sd_ms';
    const penalty = tooShort && rhythmRule ? 0 : r.penalty(features);
    if (!r.decisive) {
      total += r.weight * penalty;
      wsum += r.weight;
    }
    rules.push({
      name: r.name,
      explain: r.explain,
      value: features[r.name],
      weight: r.weight,
      penalty,
    });
  }
  return { score: wsum > 0 ? total / wsum : 0, rules };
}

/** Facts that settle it on their own, whatever the weighted score says. */
export function decisiveFacts(features: TextFeatures): string[] {
  return RULES.filter((r) => r.decisive && r.penalty(features) > 0).map((r) => r.name);
}

export function evaluate(features: TextFeatures | null, correct: boolean): TextState {
  if (!features) return { ...IDLE_STATE, correct };
  const { score, rules } = scoreEntry(features);
  const flagged = score >= REJECT_AT || decisiveFacts(features).length > 0;
  const solved = correct && !flagged;
  return {
    verdict: !correct ? 'fail' : solved ? 'pass' : 'fail',
    score,
    features,
    rules,
    solved,
    correct,
    flagged,
  };
}
