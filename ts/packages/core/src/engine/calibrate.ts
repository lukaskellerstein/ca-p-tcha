/**
 * Stage E — Calibration (PIE §6.6).
 *
 * Stages A-D are a forward model with five free parameters. Calibration closes
 * the loop: generate M gestures, measure them with the *Phase 1 analyser* — the
 * same code that measured the humans — and move theta until the measured
 * statistics land on the profile's.
 *
 * This runs once per profile, offline. Runtime generation never optimises.
 */

import type {
  CalibratedProfile,
  KinematicProfile,
  Point,
  Theta,
} from '../types.js';
import { analyze } from '../kinematics/features.js';
import { mean, percentile, stddev } from '../kinematics/stats.js';
import { GENERATOR_VERSION, generateManifest, IDENTITY_THETA, type GenerateOptions } from './generate.js';
import { Rng, seedFrom } from './prng.js';

/** §6.6: the loss is evaluated over this many generated gestures. */
export const DEFAULT_M = 200;

/** Statistic names the loss is built from. Jerk is deliberately absent (§6.5). */
export type TargetKey =
  | 'duration_ms.mu'
  | 'peak_velocity_px_s.mu'
  | 'time_to_peak_frac.mu'
  | 'velocity_px_s.mu'
  | 'velocity_px_s.sigma'
  | 'velocity_px_s.p95'
  | 'path_efficiency.mu'
  | 'curvature_abs.mu'
  | 'submovement_count.mu';

export type Target = { key: TargetKey; target: number; scale: number; weight: number };

/**
 * Fit targets and their scales.
 *
 * `scale_k` is the statistic's own sigma, so every term of the loss is in units
 * of standard deviations and the weights are comparable. The DoD's "within
 * 0.25 sigma" (§6.7) is then literally "every residual below 0.25".
 */
export function fitTargets(profile: KinematicProfile): Target[] {
  const t = profile.timing;
  const k = profile.kinematics;
  const g = profile.geometry;
  const w = 1;
  return [
    { key: 'duration_ms.mu', target: t.duration_ms.mu, scale: t.duration_ms.sigma, weight: w },
    {
      key: 'peak_velocity_px_s.mu',
      target: t.peak_velocity_px_s.mu,
      scale: t.peak_velocity_px_s.sigma,
      weight: w,
    },
    {
      key: 'time_to_peak_frac.mu',
      target: t.time_to_peak_frac.mu,
      scale: t.time_to_peak_frac.sigma,
      weight: w,
    },
    { key: 'velocity_px_s.mu', target: k.velocity_px_s.mu, scale: k.velocity_px_s.sigma, weight: w },
    {
      key: 'velocity_px_s.sigma',
      target: k.velocity_px_s.sigma,
      scale: k.velocity_px_s.sigma,
      weight: w,
    },
    {
      key: 'velocity_px_s.p95',
      target: k.velocity_px_s.p95,
      scale: k.velocity_px_s.sigma,
      weight: w,
    },
    {
      key: 'path_efficiency.mu',
      target: g.path_efficiency.mu,
      scale: g.path_efficiency.sigma,
      weight: w,
    },
    { key: 'curvature_abs.mu', target: g.curvature_abs.mu, scale: g.curvature_abs.sigma, weight: w },
    {
      key: 'submovement_count.mu',
      target: t.submovement_count.mu,
      scale: t.submovement_count.sigma,
      weight: w,
    },
  ];
}

export type Measurement = Record<TargetKey, number>;

export type MeasureOptions = {
  /** Number of gestures. */
  m?: number;
  /** Label for the fixed seed sequence. Identical labels give identical batches. */
  seedLabel?: string;
  /** Chord lengths to generate at. Defaults to a spread around the profile's median. */
  chords?: number[];
  generate?: GenerateOptions;
};

/**
 * Generate a batch and measure it with the Phase 1 analyser.
 *
 * The seed sequence is a pure function of `seedLabel` and the index, so the loss
 * surface is a fixed function of theta. Redrawing seeds per iteration would make
 * the optimiser chase sampling noise, and it would not converge (§6.6).
 */
export function measureBatch(
  profile: KinematicProfile,
  theta: Theta,
  opts: MeasureOptions = {},
): Measurement {
  const m = opts.m ?? DEFAULT_M;
  const label = opts.seedLabel ?? 'calibrate';
  const chords = opts.chords ?? defaultChords(profile, m, label);
  const withTheta: KinematicProfile & { theta: Theta } = { ...profile, theta };

  const durations: number[] = [];
  const peaks: number[] = [];
  const ttp: number[] = [];
  const efficiency: number[] = [];
  const subCounts: number[] = [];
  const velocities: number[] = [];
  const curvatures: number[] = [];

  for (let i = 0; i < m; i++) {
    const chord = chords[i % chords.length];
    const a: Point = { x: 300, y: 500 };
    const b: Point = { x: 300 + chord, y: 500 };
    const manifest = generateManifest(withTheta, a, b, seedFrom(label, i), opts.generate);
    const k = analyze(manifest.samples);

    durations.push(k.scalars.duration_ms);
    peaks.push(k.scalars.peak_velocity_px_s);
    ttp.push(k.scalars.time_to_peak_frac);
    efficiency.push(k.scalars.path_efficiency);
    subCounts.push(k.scalars.submovement_count);
    for (let j = k.win.lo; j <= k.win.hi; j++) {
      if (k.active[j] !== 1) continue;
      velocities.push(k.v[j]);
      if (!Number.isNaN(k.curvature[j])) curvatures.push(k.curvature[j]);
    }
  }

  return {
    'duration_ms.mu': mean(durations),
    'peak_velocity_px_s.mu': mean(peaks),
    'time_to_peak_frac.mu': mean(ttp),
    'velocity_px_s.mu': mean(velocities),
    'velocity_px_s.sigma': stddev(velocities),
    'velocity_px_s.p95': percentile(velocities, 0.95),
    'path_efficiency.mu': mean(efficiency),
    'curvature_abs.mu': curvatures.length ? mean(curvatures) : 0,
    'submovement_count.mu': mean(subCounts),
  };
}

/**
 * Chord lengths for a calibration batch: a lognormal spread around the distance
 * the profile was actually captured at. Calibrating at one exact distance
 * overfits `peak_velocity_px_s` to that distance.
 */
function defaultChords(profile: KinematicProfile, m: number, label: string): number[] {
  const median = profile.metadata.capture.median_chord_px;
  const base = median > 1 ? median : 280;
  const rng = new Rng(seedFrom(`${label}/chords`, 0));
  const out: number[] = [];
  for (let i = 0; i < m; i++) {
    out.push(base * Math.min(2, Math.max(0.5, Math.exp(rng.gaussian(0, 0.18)))));
  }
  return out;
}

export type LossResult = {
  loss: number;
  /** Signed residual per target, in units of that target's own sigma. */
  residuals: Record<string, number>;
};

export function computeLoss(measured: Measurement, targets: Target[]): LossResult {
  let loss = 0;
  const residuals: Record<string, number> = {};
  for (const t of targets) {
    const scale = Math.abs(t.scale) > 1e-12 ? Math.abs(t.scale) : 1;
    const r = (measured[t.key] - t.target) / scale;
    residuals[t.key] = r;
    loss += t.weight * r * r;
  }
  return { loss, residuals };
}

// ---------------------------------------------------------------------------
// Nelder-Mead
// ---------------------------------------------------------------------------

const PARAM_ORDER: (keyof Theta)[] = [
  'kappa_T',
  'kappa_v',
  'kappa_drift',
  'kappa_tremor',
  'kappa_corr',
];

const BOUNDS: Record<keyof Theta, [number, number]> = {
  kappa_T: [0.1, 3],
  kappa_v: [0.2, 5],
  kappa_drift: [0, 8],
  kappa_tremor: [0, 8],
  kappa_corr: [0, 6],
};

function toVector(theta: Theta): number[] {
  return PARAM_ORDER.map((k) => theta[k]);
}

function fromVector(v: number[]): Theta {
  const out = {} as Theta;
  PARAM_ORDER.forEach((k, i) => {
    const [lo, hi] = BOUNDS[k];
    out[k] = Math.min(hi, Math.max(lo, v[i]));
  });
  return out;
}

export type CalibrateOptions = MeasureOptions & {
  /** §6.6: at most 60 iterations, per pass. */
  maxIterations?: number;
  start?: Theta;
  /**
   * Run the minimax polish pass after the L2 pass. Default true.
   *
   * §6.6 defines the loss as a weighted sum of squares; §6.7 grades on a
   * max-norm — *every* target within 0.25 sigma. Those are different objectives
   * and they have different optima. On the reference profile the L2 optimum is
   * genuinely converged (four restarts, 200 iterations, same point) with
   * `submovement_count` parked at 0.34 sigma, because the sum is happy to trade
   * one target out to 0.34 in exchange for driving six others below 0.1.
   * kappa_corr swaps `time_to_peak_frac` against `submovement_count` directly,
   * so a feasible point does exist — the sum-of-squares objective just has no
   * reason to prefer it. The second pass optimises the quantity the DoD grades.
   */
  polish?: boolean;
  onIteration?: (info: { iteration: number; loss: number; theta: Theta }) => void;
};

export type CalibrateResult = {
  theta: Theta;
  /** The §6.6 weighted sum of squares at the returned theta. */
  loss: number;
  /** max_k |residual_k| at the returned theta — what §6.7 grades. */
  worstResidual: number;
  residuals: Record<string, number>;
  iterations: number;
  /** Loss at theta = 1, for comparison. */
  initialLoss: number;
};

/**
 * Nelder-Mead on an arbitrary objective. Standard coefficients: reflection 1,
 * expansion 2, contraction 0.5, shrink 0.5.
 */
function nelderMead(
  f: (v: number[]) => number,
  start: number[],
  maxIter: number,
  onIteration?: (iteration: number, value: number, v: number[]) => void,
): { v: number[]; f: number; iterations: number } {
  const n = start.length;
  const simplex: { v: number[]; f: number }[] = [{ v: start, f: f(start) }];
  for (let i = 0; i < n; i++) {
    const v = [...start];
    v[i] = v[i] + (Math.abs(v[i]) > 1e-6 ? 0.2 * v[i] : 0.2);
    simplex.push({ v, f: f(v) });
  }

  let iterations = 0;
  for (; iterations < maxIter; iterations++) {
    simplex.sort((p, q) => p.f - q.f);
    onIteration?.(iterations, simplex[0].f, simplex[0].v);
    if (Math.abs(simplex[n].f - simplex[0].f) < 1e-6) break;

    const centroid = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) centroid[j] += simplex[i].v[j] / n;
    }
    const worst = simplex[n];

    const reflected = centroid.map((c, j) => c + (c - worst.v[j]));
    const fr = f(reflected);

    if (fr < simplex[0].f) {
      const expanded = centroid.map((c, j) => c + 2 * (reflected[j] - c));
      const fe = f(expanded);
      simplex[n] = fe < fr ? { v: expanded, f: fe } : { v: reflected, f: fr };
      continue;
    }
    if (fr < simplex[n - 1].f) {
      simplex[n] = { v: reflected, f: fr };
      continue;
    }
    const contracted = centroid.map((c, j) => c + 0.5 * (worst.v[j] - c));
    const fc = f(contracted);
    if (fc < worst.f) {
      simplex[n] = { v: contracted, f: fc };
      continue;
    }
    for (let i = 1; i <= n; i++) {
      const v = simplex[i].v.map((x, j) => simplex[0].v[j] + 0.5 * (x - simplex[0].v[j]));
      simplex[i] = { v, f: f(v) };
    }
  }
  simplex.sort((p, q) => p.f - q.f);
  return { v: simplex[0].v, f: simplex[0].f, iterations };
}

export function calibrateTheta(
  profile: KinematicProfile,
  opts: CalibrateOptions = {},
): CalibrateResult {
  const targets = fitTargets(profile);
  const maxIter = opts.maxIterations ?? 60;
  const m = opts.m ?? DEFAULT_M;
  const label = opts.seedLabel ?? 'calibrate';
  const chords = opts.chords ?? defaultChords(profile, m, label);

  const residualsAt = (v: number[]): Record<string, number> => {
    const measured = measureBatch(profile, fromVector(v), {
      m,
      seedLabel: label,
      chords,
      generate: opts.generate,
    });
    return computeLoss(measured, targets).residuals;
  };

  const l2 = (v: number[]): number => {
    const r = residualsAt(v);
    let acc = 0;
    for (const t of targets) acc += t.weight * r[t.key] * r[t.key];
    return Number.isFinite(acc) ? acc : 1e12;
  };

  // Smooth tie-break: among equally-feasible points prefer the smaller sum, so
  // the polish pass does not wander along the max-norm's flat ridges.
  const minimax = (v: number[]): number => {
    const r = residualsAt(v);
    let worst = 0;
    let acc = 0;
    for (const t of targets) {
      const a = Math.abs(r[t.key]);
      if (a > worst) worst = a;
      acc += a * a;
    }
    const out = worst + 1e-3 * acc;
    return Number.isFinite(out) ? out : 1e12;
  };

  const start = toVector(opts.start ?? IDENTITY_THETA);
  const initialLoss = l2(start);

  const pass1 = nelderMead(l2, start, maxIter, (i, value, v) =>
    opts.onIteration?.({ iteration: i, loss: value, theta: fromVector(v) }),
  );

  let best = pass1.v;
  let iterations = pass1.iterations;
  if (opts.polish !== false) {
    const pass2 = nelderMead(minimax, pass1.v, maxIter, (i, value, v) =>
      opts.onIteration?.({ iteration: maxIter + i, loss: value, theta: fromVector(v) }),
    );
    // Only keep the polish if it actually improved the graded quantity.
    const worstOf = (v: number[]) => Math.max(...Object.values(residualsAt(v)).map(Math.abs));
    if (worstOf(pass2.v) < worstOf(pass1.v)) best = pass2.v;
    iterations += pass2.iterations;
  }

  const theta = fromVector(best);
  const measured = measureBatch(profile, theta, {
    m,
    seedLabel: label,
    chords,
    generate: opts.generate,
  });
  const { loss, residuals } = computeLoss(measured, targets);
  const worstResidual = Math.max(...Object.values(residuals).map(Math.abs));

  return { theta, loss, worstResidual, residuals, iterations, initialLoss };
}

/** §6.6: `CalibratedProfile = KinematicProfile + { theta, loss, calibrated_at, generator_version }`. */
export function calibrate(
  profile: KinematicProfile,
  opts: CalibrateOptions = {},
): CalibratedProfile {
  const r = calibrateTheta(profile, opts);
  return {
    ...profile,
    theta: r.theta,
    loss: round6(r.loss),
    calibrated_at: new Date().toISOString(),
    generator_version: GENERATOR_VERSION,
    calibration_residuals: Object.fromEntries(
      Object.entries(r.residuals).map(([k, v]) => [k, round6(v)]),
    ),
  };
}

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}
