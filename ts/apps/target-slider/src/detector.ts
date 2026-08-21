/**
 * The detector you own.
 *
 * Deliberately small and entirely readable, so the lab's findings are about
 * behaviour rather than about an opaque model. It runs on the pointer events
 * this page observed and nothing else — no analyser, no profile, no server
 * round trip, because that is what a real client-side check can afford.
 *
 * Now a plain module rather than script-tag JavaScript, which means it is unit
 * tested (see detector.spec.ts) instead of only ever exercised through a
 * browser.
 */

export type DetectorSample = { x: number; y: number; t: number };

export type DetectorFeatures = {
  /** Largest excursion from the straight line joining the endpoints, over chord. */
  bow: number;
  /** Peak speed over mean speed. A constant-velocity path sits at ~1. */
  peak_over_mean: number;
  velocity_cv: number;
  interval_cv: number;
  integer_fraction: number;
  duration_ms: number;
  sample_count: number;
};

export type RuleResult = {
  name: keyof DetectorFeatures;
  explain: string;
  value: number;
  weight: number;
  /** 0 = inside the human band, 1 = fully outside. */
  penalty: number;
};

export type DetectorVerdict = 'pass' | 'fail' | 'undetermined';

export type DetectorState = {
  verdict: DetectorVerdict;
  score: number | null;
  features: DetectorFeatures | null;
  rules: RuleResult[];
  reached: boolean;
  solved: boolean;
  /**
   * Did the MOTION look automated, regardless of whether the answer was right?
   *
   * Separate from `solved` on purpose. `verdict` alone cannot carry both facts:
   * a drag that stops short and a drag that arrives robotically are both
   * `fail`, and pooling them would count someone who could not work out where
   * to drag as a robot who was caught moving. Those are different findings
   * about a CAPTCHA, so the detector reports them separately.
   */
  flagged: boolean;
};

/** A gesture scoring at or above this is rejected. */
export const REJECT_AT = 0.5;

/**
 * Bump this whenever a feature, weight or threshold below changes.
 *
 * A run record names the detector version (spec 02 §7.3) so two flag rates
 * measured either side of a change cannot be pooled into one number by someone
 * reading the report a month later.
 */
export const DETECTOR_VERSION = 'slider-1';

export const IDLE_STATE: DetectorState = {
  verdict: 'undetermined',
  score: null,
  features: null,
  rules: [],
  reached: false,
  solved: false,
  flagged: false,
};

function mean(a: readonly number[]): number {
  let s = 0;
  for (const v of a) s += v;
  return a.length ? s / a.length : 0;
}

function sd(a: readonly number[]): number {
  if (a.length < 2) return 0;
  const m = mean(a);
  let s = 0;
  for (const v of a) s += (v - m) * (v - m);
  return Math.sqrt(s / (a.length - 1));
}

export function extractFeatures(samples: readonly DetectorSample[]): DetectorFeatures | null {
  const n = samples.length;
  if (n < 8) return null;

  let integers = 0;
  const intervals: number[] = [];
  const speeds: number[] = [];

  for (let i = 1; i < n; i++) {
    const dx = samples[i].x - samples[i - 1].x;
    const dy = samples[i].y - samples[i - 1].y;
    const dt = samples[i].t - samples[i - 1].t;
    if (dt > 0) {
      intervals.push(dt);
      speeds.push(Math.hypot(dx, dy) / (dt / 1000));
    }
  }
  for (const s of samples) {
    if (Number.isInteger(s.x) && Number.isInteger(s.y)) integers++;
  }

  const cdx = samples[n - 1].x - samples[0].x;
  const cdy = samples[n - 1].y - samples[0].y;
  const chord = Math.hypot(cdx, cdy);

  // Perpendicular deviation, not chord/pathLength. Integer quantisation of a
  // slightly-diagonal line inflates path length into a staircase, so a
  // perfectly straight robot scores ~0.96 on straightness and slips past.
  let maxPerp = 0;
  if (chord > 0) {
    const ux = cdx / chord;
    const uy = cdy / chord;
    for (const s of samples) {
      const px = s.x - samples[0].x;
      const py = s.y - samples[0].y;
      maxPerp = Math.max(maxPerp, Math.abs(px * -uy + py * ux));
    }
  }

  const vMean = mean(speeds);
  const iMean = mean(intervals);
  return {
    bow: chord > 0 ? maxPerp / chord : 0,
    peak_over_mean: vMean > 0 ? Math.max(...speeds) / vMean : 0,
    velocity_cv: vMean > 0 ? sd(speeds) / vMean : 0,
    interval_cv: iMean > 0 ? sd(intervals) / iMean : 0,
    integer_fraction: integers / n,
    duration_ms: samples[n - 1].t - samples[0].t,
    sample_count: n,
  };
}

/**
 * Graded penalty: 0 above `lo`, ramping to 1 at `floor`.
 *
 * Graded rather than binary so the score says how far outside the human band a
 * gesture sits, not merely whether it is.
 */
function ramp(x: number, lo: number, floor: number): number {
  if (x >= lo) return 0;
  if (x <= floor) return 1;
  return (lo - x) / (lo - floor);
}

/**
 * Thresholds are calibrated against this operator's own traffic: each `lo` sits
 * at roughly the 2nd percentile of observed human gestures, so a rule costs
 * about 2% in false positives. The percentiles quoted are from the 200-trace
 * held-out set (see the repo README).
 */
export const RULES: {
  name: keyof DetectorFeatures;
  weight: number;
  explain: string;
  penalty: (f: DetectorFeatures) => number;
}[] = [
  {
    name: 'bow',
    weight: 1.4,
    explain: 'no lateral deviation (human p02 = 0.006)',
    penalty: (f) => ramp(f.bow, 0.006, 0.001),
  },
  {
    name: 'peak_over_mean',
    weight: 1.3,
    explain: 'flat velocity profile (human p02 = 1.74)',
    penalty: (f) => ramp(f.peak_over_mean, 1.75, 1.15),
  },
  {
    name: 'velocity_cv',
    weight: 1.3,
    explain: 'near-constant speed (human p02 = 0.46)',
    penalty: (f) => ramp(f.velocity_cv, 0.45, 0.15),
  },
  {
    name: 'interval_cv',
    weight: 1.0,
    explain: 'metronomic event timing (human p02 = 0.31)',
    penalty: (f) => ramp(f.interval_cv, 0.28, 0.05),
  },
  {
    name: 'duration_ms',
    weight: 0.6,
    explain: 'inhumanly fast or implausibly slow',
    penalty: (f) => (f.duration_ms < 150 || f.duration_ms > 5000 ? 1 : 0),
  },
  {
    name: 'sample_count',
    weight: 0.4,
    explain: 'too few points to be a real gesture',
    penalty: (f) => ramp(f.sample_count, 25, 10),
  },
];

export function scoreGesture(features: DetectorFeatures): { score: number; rules: RuleResult[] } {
  let total = 0;
  let wsum = 0;
  const rules: RuleResult[] = [];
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

/** Full evaluation: did it land in the zone, and does the motion look human? */
export function evaluate(samples: readonly DetectorSample[], reached: boolean): DetectorState {
  const features = extractFeatures(samples);
  if (!features) return { ...IDLE_STATE, reached };
  const { score, rules } = scoreGesture(features);
  const flagged = score >= REJECT_AT;
  const solved = reached && !flagged;
  return {
    verdict: !reached ? 'fail' : solved ? 'pass' : 'fail',
    score,
    features,
    rules,
    reached,
    solved,
    flagged,
  };
}
