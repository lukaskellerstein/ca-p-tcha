/**
 * The audio-challenge detector (spec 03 §5.7).
 *
 * Two of its features come free with the family and are worth more than
 * anything the typing half contributes:
 *
 *   replay_count                        a person replays a noisy clip. A machine
 *                                       that transcribed it once does not need to.
 *   answered_before_playback_complete   decisive on its own: an answer that
 *                                       existed before the audio finished was
 *                                       not obtained by listening.
 *
 * The second is the only feature in this repo that is *proof* rather than
 * evidence, and it is worth noticing why: it does not describe how something
 * behaved, it describes a causal impossibility. Most behavioural features cannot
 * do that, which is exactly why they need distributions and intervals.
 */

import { isMechanicalRhythm, MECHANICAL_RHYTHM, typingStats, type KeyEvent } from '@pie/core';

export type AudioFeatures = {
  /** How many times the clip was played. */
  replay_count: number;
  /** 1 if the answer was submitted before the first playback finished. */
  answered_before_playback_complete: number;
  /** Playback start to submit, ms. */
  listen_to_submit_ms: number;
  dwell_sd_ms: number;
  flight_sd_ms: number;
  /** The value appeared without keystrokes. */
  paste_like: number;
  /** Both timing spreads at zero — proof, not evidence. See the text detector. */
  mechanical_rhythm: number;
  keystrokes: number;
};

export type AudioVerdict = 'pass' | 'fail' | 'undetermined';

export type AudioState = {
  verdict: AudioVerdict;
  score: number | null;
  features: AudioFeatures | null;
  rules: {
    name: keyof AudioFeatures;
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
export const DETECTOR_VERSION = 'audio-2';

export const IDLE_STATE: AudioState = {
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
  meta: {
    replays: number;
    prematureAnswer: boolean;
    listenToSubmitMs: number;
    pasteLike: number;
  },
): AudioFeatures {
  const stats = typingStats(keys);
  return {
    replay_count: meta.replays,
    answered_before_playback_complete: meta.prematureAnswer ? 1 : 0,
    listen_to_submit_ms: meta.listenToSubmitMs,
    dwell_sd_ms: stats.dwell_sd_ms,
    flight_sd_ms: stats.flight_sd_ms,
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

/**
 * `decisive` rules are scored but NOT averaged in.
 *
 * Discovered by testing, and it is a general point about this kind of detector:
 * a decisive feature inside a weighted mean dilutes every other feature whenever
 * it does not fire. With `answered_before_playback_complete` in the average, an
 * instantly-typed answer to a fully-played clip scored 0.371 and passed — the
 * evidence rules were being divided by a weight belonging to a rule that had
 * nothing to say. So proof is handled by an OR, and the mean is left to describe
 * the evidence.
 */
export const RULES: {
  name: keyof AudioFeatures;
  weight: number;
  explain: string;
  decisive?: boolean;
  penalty: (f: AudioFeatures) => number;
}[] = [
  {
    name: 'answered_before_playback_complete',
    weight: 0,
    decisive: true,
    explain: 'the answer existed before the clip finished playing — it was not obtained by listening',
    penalty: (f) => f.answered_before_playback_complete,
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
    name: 'replay_count',
    weight: 0.8,
    explain: 'the clip was never replayed (a person usually needs it twice)',
    penalty: (f) => (f.replay_count <= 1 ? 0.5 : 0),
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
];

export function scoreAttempt(features: AudioFeatures): {
  score: number;
  rules: AudioState['rules'];
} {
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
  const rules: AudioState['rules'] = [];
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

/**
 * Facts that settle it on their own, whatever the weighted score says.
 *
 * `answered_before_playback_complete` is the strongest one anywhere in this
 * repo, because it is not behavioural at all: it says the answer existed before
 * the information needed to produce it had been played.
 */
export function decisiveFacts(features: AudioFeatures): string[] {
  return RULES.filter((r) => r.decisive && r.penalty(features) > 0).map((r) => r.name);
}

export function evaluate(features: AudioFeatures | null, correct: boolean): AudioState {
  if (!features) return { ...IDLE_STATE, correct };
  const { score, rules } = scoreAttempt(features);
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
