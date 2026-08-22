/**
 * The puzzle-piece detector (spec 03 §5.4).
 *
 * Not the slider's detector. That one measures the whole drag — straightness,
 * velocity shape, sample rate. This one measures the **endgame**, because that
 * is what a precision challenge actually asks for and it is where the two
 * differ: a hand closing on a gap arrives in two phases, ballistic then
 * corrective, dithers, and lands *near* the target. A driver aims at a
 * coordinate and stops dead on it.
 *
 * `final_error_px` is the feature most likely to be novel, and it inverts the
 * usual intuition: **being too accurate is the tell.** A person asked to align
 * two edges within 5 px lands scattered inside that window; a program lands at
 * zero every time, because zero is what it was told to do.
 */

export type Sample = { x: number; y: number; t: number };

export type PuzzleFeatures = {
  /** Direction reversals in the last 15% of travel — a hand hunts, a driver does not. */
  terminal_corrections: number;
  /** Time between the pointer stopping and the button coming up, ms. */
  dwell_before_release_ms: number;
  /** How far from perfect the piece was left, px. Suspiciously small is suspicious. */
  final_error_px: number;
  /** Mean speed over the last 15% of travel, as a fraction of peak. */
  approach_decel_ratio: number;
  /** Near-stops during the drag, where the pointer dropped below 12% of peak. */
  pause_count: number;
  /** Pointer samples in the drag. */
  drag_samples: number;
};

export type PuzzleVerdict = 'pass' | 'fail' | 'undetermined';

export type PuzzleState = {
  verdict: PuzzleVerdict;
  score: number | null;
  features: PuzzleFeatures | null;
  rules: {
    name: keyof PuzzleFeatures;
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

/**
 * Bump whenever a feature, weight or threshold changes (spec 02 §7.3).
 *
 * `puzzle-2` changes two things, and both move rates, so no run either side of
 * this string may be pooled with one from the other:
 *
 *  1. `dwell_before_release_ms` now carries a real value. Under `puzzle-1` the
 *     page measured the pointerup against itself and the feature was always 0,
 *     which charged every attempt — a hand's included — a flat 1.0 of the 5.5
 *     available weight.
 *  2. The floor for scoring at all drops from 8 samples to 2. Under `puzzle-1`
 *     a two-event drag scored `null`, and `null` reads as `flagged: false` —
 *     so the crudest arm in the repo, Playwright's own `move/down/move/up`,
 *     was the one input the detector declined to judge. Measured 5/5
 *     unflagged. `drag_samples` already existed to punish exactly that; it
 *     could simply never fire at full penalty.
 */
export const DETECTOR_VERSION = 'puzzle-2';

export const IDLE_STATE: PuzzleState = {
  verdict: 'undetermined',
  score: null,
  features: null,
  rules: [],
  solved: false,
  correct: false,
  flagged: false,
};

/**
 * The fewest samples that still describe a drag: two points make one interval,
 * and one interval is enough for a speed, a direction and an arrival.
 *
 * Deliberately not eight. A detector that abstains on sparse input does not
 * return "unknown" to the page — it returns `flagged: false`, because
 * `evaluate(null)` is the idle state. So the higher the floor, the cruder the
 * automation that walks through: below eight samples sat `move/down/move/up`,
 * which is what an off-the-shelf driver emits and the one thing this pipeline
 * must never miss (spec 01 §8.5). Judging it is not a lowered bar — every rule
 * still applies, and `drag_samples` exists to say a two-event drag is not a hand.
 */
const MIN_SAMPLES = 2;

export function extractFeatures(
  drag: readonly Sample[],
  finalErrorPx: number,
  releaseGapMs: number,
): PuzzleFeatures | null {
  if (drag.length < MIN_SAMPLES) return null;

  const speeds: number[] = [];
  const dx: number[] = [];
  for (let i = 1; i < drag.length; i++) {
    const dt = Math.max(1e-3, (drag[i].t - drag[i - 1].t) / 1000);
    const step = drag[i].x - drag[i - 1].x;
    dx.push(step);
    speeds.push(Math.hypot(step, drag[i].y - drag[i - 1].y) / dt);
  }
  const peak = Math.max(...speeds, 1e-9);

  // The last 15% by *distance*, not by sample count: a hand that dithers at the
  // end spends many samples covering very little ground, and counting samples
  // would put the whole hunt outside the window meant to contain it.
  const total = Math.abs(drag[drag.length - 1].x - drag[0].x) || 1;
  let acc = 0;
  let tailStart = dx.length - 1;
  for (let i = dx.length - 1; i >= 0; i--) {
    acc += Math.abs(dx[i]);
    if (acc >= 0.15 * total) {
      tailStart = i;
      break;
    }
  }

  const tail = dx.slice(tailStart);
  let reversals = 0;
  for (let i = 1; i < tail.length; i++) {
    // Ignore sub-pixel jitter: quantisation alone flips sign constantly.
    if (Math.abs(tail[i]) < 0.25 || Math.abs(tail[i - 1]) < 0.25) continue;
    if (Math.sign(tail[i]) !== Math.sign(tail[i - 1])) reversals++;
  }

  const tailSpeeds = speeds.slice(tailStart);
  const tailMean = tailSpeeds.reduce((a, b) => a + b, 0) / Math.max(1, tailSpeeds.length);

  return {
    terminal_corrections: reversals,
    dwell_before_release_ms: releaseGapMs,
    final_error_px: Math.abs(finalErrorPx),
    approach_decel_ratio: tailMean / peak,
    pause_count: speeds.filter((s, i) => i > 0 && s < 0.12 * peak && speeds[i - 1] >= 0.12 * peak)
      .length,
    drag_samples: drag.length,
  };
}

function ramp(x: number, lo: number, floor: number): number {
  if (x >= lo) return 0;
  if (x <= floor) return 1;
  return (lo - x) / (lo - floor);
}

export const RULES: {
  name: keyof PuzzleFeatures;
  weight: number;
  explain: string;
  penalty: (f: PuzzleFeatures) => number;
}[] = [
  {
    name: 'final_error_px',
    weight: 1.5,
    explain: 'the piece landed too exactly — a hand asked for ±5 px scatters inside the window',
    penalty: (f) => ramp(f.final_error_px, 1.2, 0.05),
  },
  {
    name: 'terminal_corrections',
    weight: 1.4,
    explain: 'no hunting at the end: a hand overshoots the gap and comes back',
    penalty: (f) => (f.terminal_corrections >= 1 ? 0 : 1),
  },
  {
    name: 'dwell_before_release_ms',
    weight: 1.0,
    explain: 'the button came up the instant the pointer stopped, with no check',
    penalty: (f) => ramp(f.dwell_before_release_ms, 120, 10),
  },
  {
    name: 'approach_decel_ratio',
    weight: 0.9,
    explain: 'arrived at full speed instead of slowing into the gap',
    penalty: (f) => (f.approach_decel_ratio > 0.55 ? 1 : 0),
  },
  {
    name: 'drag_samples',
    weight: 0.7,
    explain: 'the drag carried almost no pointer events',
    penalty: (f) => ramp(f.drag_samples, 40, 4),
  },
];

export function scoreDrag(features: PuzzleFeatures): {
  score: number;
  rules: PuzzleState['rules'];
} {
  let total = 0;
  let wsum = 0;
  const rules: PuzzleState['rules'] = [];
  for (const r of RULES) {
    const penalty = r.penalty(features);
    total += r.weight * penalty;
    wsum += r.weight;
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

export function evaluate(features: PuzzleFeatures | null, correct: boolean): PuzzleState {
  if (!features) return { ...IDLE_STATE, correct };
  const { score, rules } = scoreDrag(features);
  const flagged = score >= REJECT_AT;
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
