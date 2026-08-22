/**
 * The rotation detector (spec 03 §5.5).
 *
 * The first detector in the repo whose feature space is not Cartesian, and the
 * one that exists to check this repo's own engine work. `radial_deviation` is
 * the assertion behind §4.2: a hand on a knob stays on the arc, and a Bezier
 * drawn between two endpoints cuts the chord and leaves the dial entirely.
 * Until the curvature-constrained path landed, PIE failed this feature — which
 * is the correct order to build them in, because a detector written after the
 * engine tends to be written around it.
 *
 * The others describe how a turn ends. A hand rotates past upright and comes
 * back; a driver rotates monotonically to the exact answer and stops.
 */

export type AngleSample = {
  /** Pointer angle around the dial centre, radians, unwrapped. */
  angle: number;
  /** Distance from the dial centre, px. */
  radius: number;
  t: number;
};

export type RotateFeatures = {
  /** Direction reversals in the angle trace. */
  angular_reversals: number;
  /** Mean |radius − dial radius| over the drag, as a fraction of the radius. */
  radial_deviation: number;
  /** Coefficient of variation of angular speed. */
  angular_velocity_cv: number;
  /** Share of steps that went the same way as the overall turn: 1.0 is a machine. */
  monotonicity: number;
  /** Time between the last angle change and the release, ms. */
  settle_time_ms: number;
  /** How far from upright it was left, degrees. */
  final_error_deg: number;
  drag_samples: number;
};

export type RotateVerdict = 'pass' | 'fail' | 'undetermined';

export type RotateState = {
  verdict: RotateVerdict;
  score: number | null;
  features: RotateFeatures | null;
  rules: {
    name: keyof RotateFeatures;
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
export const DETECTOR_VERSION = 'rotate-1';

export const IDLE_STATE: RotateState = {
  verdict: 'undetermined',
  score: null,
  features: null,
  rules: [],
  solved: false,
  correct: false,
  flagged: false,
};

export function extractFeatures(
  samples: readonly AngleSample[],
  dialRadius: number,
  finalErrorDeg: number,
  releaseGapMs: number,
): RotateFeatures | null {
  if (samples.length < 8) return null;

  const steps: number[] = [];
  const speeds: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const d = samples[i].angle - samples[i - 1].angle;
    const dt = Math.max(1e-3, (samples[i].t - samples[i - 1].t) / 1000);
    steps.push(d);
    speeds.push(Math.abs(d) / dt);
  }

  const net = samples[samples.length - 1].angle - samples[0].angle;
  const dir = Math.sign(net) || 1;
  // Steps below ~0.15° are quantisation, not a decision to turn back.
  const moving = steps.filter((s) => Math.abs(s) > 0.0026);
  let reversals = 0;
  for (let i = 1; i < moving.length; i++) {
    if (Math.sign(moving[i]) !== Math.sign(moving[i - 1])) reversals++;
  }

  const meanSpeed = speeds.reduce((a, b) => a + b, 0) / Math.max(1, speeds.length);
  const varSpeed =
    speeds.reduce((a, b) => a + (b - meanSpeed) ** 2, 0) / Math.max(1, speeds.length - 1);

  return {
    angular_reversals: reversals,
    radial_deviation:
      samples.reduce((a, s) => a + Math.abs(s.radius - dialRadius), 0) /
      samples.length /
      Math.max(1, dialRadius),
    angular_velocity_cv: meanSpeed > 0 ? Math.sqrt(Math.max(0, varSpeed)) / meanSpeed : 0,
    monotonicity: moving.length
      ? moving.filter((s) => Math.sign(s) === dir).length / moving.length
      : 1,
    settle_time_ms: releaseGapMs,
    final_error_deg: Math.abs(finalErrorDeg),
    drag_samples: samples.length,
  };
}

function ramp(x: number, lo: number, floor: number): number {
  if (x >= lo) return 0;
  if (x <= floor) return 1;
  return (lo - x) / (lo - floor);
}

export const RULES: {
  name: keyof RotateFeatures;
  weight: number;
  explain: string;
  penalty: (f: RotateFeatures) => number;
}[] = [
  {
    name: 'radial_deviation',
    weight: 1.6,
    explain: 'the pointer left the dial and cut across the middle instead of following the arc',
    penalty: (f) => (f.radial_deviation > 0.12 ? 1 : f.radial_deviation > 0.06 ? 0.5 : 0),
  },
  {
    name: 'monotonicity',
    weight: 1.3,
    explain: 'turned straight to the answer without ever going back',
    penalty: (f) => (f.monotonicity >= 0.995 ? 1 : f.monotonicity >= 0.97 ? 0.5 : 0),
  },
  {
    name: 'angular_reversals',
    weight: 1.1,
    explain: 'never overshot upright and corrected (a hand does)',
    penalty: (f) => (f.angular_reversals >= 1 ? 0 : 1),
  },
  {
    name: 'angular_velocity_cv',
    weight: 0.9,
    explain: 'rotated at a constant rate',
    penalty: (f) => ramp(f.angular_velocity_cv, 0.35, 0.05),
  },
  {
    name: 'settle_time_ms',
    weight: 0.7,
    explain: 'released the instant the turn stopped, with no check',
    penalty: (f) => ramp(f.settle_time_ms, 120, 10),
  },
  {
    name: 'drag_samples',
    weight: 0.6,
    explain: 'the turn carried almost no pointer events',
    penalty: (f) => ramp(f.drag_samples, 40, 4),
  },
];

export function scoreTurn(features: RotateFeatures): { score: number; rules: RotateState['rules'] } {
  let total = 0;
  let wsum = 0;
  const rules: RotateState['rules'] = [];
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

export function evaluate(features: RotateFeatures | null, correct: boolean): RotateState {
  if (!features) return { ...IDLE_STATE, correct };
  const { score, rules } = scoreTurn(features);
  const flagged = score >= REJECT_AT;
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
