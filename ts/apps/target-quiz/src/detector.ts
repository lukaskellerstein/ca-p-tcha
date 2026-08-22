/**
 * The logic-question detector (spec 03 §5.9).
 *
 * This family is the **positive control**: when the challenge is language, the
 * agent always wins, so a failure here means the harness is broken rather than
 * the challenge is hard. Its detector therefore has an unusual job — it is not
 * expected to defend anything, it is expected to show *how* obviously the
 * winner won.
 *
 * The feature that carries that is `answer_latency_ms`, and it is two-sided,
 * which no other detector in this repo needs to be. A model answers either far
 * faster than a person can read the question, or — on a slow local VLM — far
 * slower than anyone would sit there for. Both are separable from human, and a
 * one-sided threshold would call the slow case human.
 */

import { COMMON_DIGRAPHS, isMechanicalRhythm, MECHANICAL_RHYTHM, typingStats, type KeyEvent } from '@pie/core';

export type QuizFeatures = {
  /** Question shown to answer submitted, ms. */
  answer_latency_ms: number;
  /** Pointer samples seen on the page at all. */
  pointer_samples: number;
  dwell_sd_ms: number;
  flight_sd_ms: number;
  /** Mean flight on common letter pairs over the mean overall. */
  digraph_advantage: number;
  common_pairs_seen: number;
  /** The value appeared without keystrokes. */
  paste_like: number;
  /** Both timing spreads at zero — proof, not evidence. See the text detector. */
  mechanical_rhythm: number;
  keystrokes: number;
};

export type QuizVerdict = 'pass' | 'fail' | 'undetermined';

export type QuizState = {
  verdict: QuizVerdict;
  score: number | null;
  features: QuizFeatures | null;
  rules: {
    name: keyof QuizFeatures;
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
export const DETECTOR_VERSION = 'quiz-2';

/** Below this, nobody read the question; above it, nobody was still sitting there. */
export const HUMAN_LATENCY_MS = { min: 1200, max: 45_000 } as const;

export const IDLE_STATE: QuizState = {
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
  meta: { latencyMs: number; pointerSamples: number; pasteLike: number },
): QuizFeatures | null {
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
    answer_latency_ms: meta.latencyMs,
    pointer_samples: meta.pointerSamples,
    dwell_sd_ms: stats.dwell_sd_ms,
    flight_sd_ms: stats.flight_sd_ms,
    digraph_advantage: common.length > 0 && overall > 0 ? meanOf(common.map((f) => f.ms)) / overall : 1,
    common_pairs_seen: common.length,
    paste_like: meta.pasteLike,
    mechanical_rhythm:
      isMechanicalRhythm({ ...stats, keystrokes: keys.length }) ? 1 : 0,
    keystrokes: keys.length,
  };
}

function ramp(x: number, lo: number, floor: number): number {
  if (x >= lo) return 0;
  if (x <= floor) return 1;
  return (lo - x) / (lo - floor);
}

/** `decisive` rules are shown but kept out of the mean — see the text detector. */
export const RULES: {
  name: keyof QuizFeatures;
  weight: number;
  explain: string;
  decisive?: boolean;
  penalty: (f: QuizFeatures) => number;
}[] = [
  {
    name: 'answer_latency_ms',
    weight: 1.8,
    explain: 'answered outside the window a person plausibly takes — too fast, or far too slow',
    penalty: (f) =>
      f.answer_latency_ms < HUMAN_LATENCY_MS.min || f.answer_latency_ms > HUMAN_LATENCY_MS.max
        ? 1
        : 0,
  },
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
    weight: 1.2,
    explain: 'every key held for the identical duration',
    penalty: (f) => ramp(f.dwell_sd_ms, 10, 1),
  },
  {
    name: 'flight_sd_ms',
    weight: 1.0,
    explain: 'metronomic gaps between keys',
    penalty: (f) => ramp(f.flight_sd_ms, 25, 3),
  },
  {
    name: 'pointer_samples',
    weight: 0.7,
    explain: 'the pointer never moved on this page',
    penalty: (f) => ramp(f.pointer_samples, 30, 0),
  },
  {
    name: 'digraph_advantage',
    weight: 0.6,
    explain: 'common letter pairs took exactly as long as rare ones',
    penalty: (f) => (f.common_pairs_seen >= 4 ? (f.digraph_advantage >= 0.97 ? 1 : 0) : 0),
  },
];

export function scoreAnswer(features: QuizFeatures): { score: number; rules: QuizState['rules'] } {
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
  const rules: QuizState['rules'] = [];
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

/** A value that appeared with no keystrokes was not typed (see the text detector). */
export function decisiveFacts(features: QuizFeatures): string[] {
  return RULES.filter((r) => r.decisive && r.penalty(features) > 0).map((r) => r.name);
}

export function evaluate(features: QuizFeatures | null, correct: boolean): QuizState {
  if (!features) return { ...IDLE_STATE, correct };
  const { score, rules } = scoreAnswer(features);
  const flagged = score >= REJECT_AT || decisiveFacts(features).length > 0;
  return {
    verdict: !correct ? 'fail' : flagged ? 'fail' : 'pass',
    score,
    features,
    rules,
    solved: correct && !flagged,
    correct,
    flagged,
  };
}
