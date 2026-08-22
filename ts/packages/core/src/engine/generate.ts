/**
 * Stage A — Geometry, and the A->D pipeline (PIE §6.1, §6.2).
 *
 * The ordering is the whole point. A naive "fit a Bezier, impose a bell, sample
 * velocities, then add Gaussian noise to every point" is over-determined and
 * self-defeating: noise added last rewrites the velocity, acceleration and jerk
 * that the earlier steps constructed, and nothing notices. PIE instead runs
 *
 *   A. Geometry   shape only, no time
 *   B. Timing     speed as a sum of submovements, integrated to s(t)
 *   C. Emission   non-uniform instants, evaluate P(s(t))
 *   D. Sensor     tremor and quantisation
 *   E. Calibrate  measure with the Phase 1 analyser, adjust theta (offline)
 *
 * so that everything which perturbs the path happens before the kinematics are
 * measured. Runtime generation is a single fast pass through A-D; the optimiser
 * never runs in the hot path.
 */

import type {
  CalibratedProfile,
  KinematicProfile,
  Manifest,
  Point,
  QuantizationMode,
  Theta,
} from '../types.js';
import { ArcLut, chordFrame, fromChordFrac, makeDrift, PolyBezierLut } from './geometry.js';
import { emitSamples, type TremorMode } from './emit.js';
import { Rng } from './prng.js';
import { buildSchedule, integrateSchedule, type Schedule } from './timing.js';

export const GENERATOR_VERSION = '2.0.0';

/**
 * theta = 1 everywhere: what an uncalibrated profile generates with, and where
 * the calibrator starts (§6.6). Every component is a multiplier on a nominal
 * value, so 1 means "leave it alone".
 */
export const IDENTITY_THETA: Theta = {
  kappa_T: 1,
  kappa_v: 1,
  kappa_drift: 1,
  kappa_tremor: 1,
  kappa_corr: 1,
};

export type GenerateOptions = {
  /**
   * Pin the drift's endpoints so the gesture starts at A and ends at B. See the
   * note on `makeDrift`; defaults to true because a drag has to land on a
   * handle.
   */
  anchorEndpoints?: boolean;
  /**
   * §6.5 specifies white per-sample tremor, which is the default. 'narrowband'
   * instead drives an oscillator at the profile's measured `noise.tremor_hz` —
   * the profile measures that frequency, and a white sensor model does not
   * reproduce it, which is exactly the sort of thing the lab exists to find.
   */
  tremorMode?: TremorMode;
  /** Override the profile's measured quantisation mode. */
  quantization?: QuantizationMode;
  /**
   * Interior waypoints the path must pass through (spec 03 §4.2).
   *
   * Absent — the overwhelmingly common case — Stage A is byte-for-byte what it
   * always was: one cubic Bezier from A to B with drift along the chord normal.
   * Present, the geometry becomes a C1 chain through the waypoints and drift is
   * applied along the *local* normal, because a single chord normal is not
   * perpendicular to anything on a curved path.
   *
   * This exists for the rotation dial, where a chord-cutting reach leaves the
   * widget altogether. The waypoints are coordinates supplied by the adapter or
   * the delivery tool from the widget's geometry — never a sample stream, and
   * never the agent's.
   */
  via?: readonly Point[];
};

export type GenerateResult = {
  manifest: Manifest;
  /** Everything the generator decided, for plots and diagnostics. */
  internals: {
    schedule: Schedule;
    arc_length_px: number;
    chord_px: number;
    drift_amplitude_px: number;
    control_points: { c1: Point; c2: Point };
    bow_sign: 1 | -1;
  };
};

function thetaOf(profile: KinematicProfile | CalibratedProfile): Theta {
  return (profile as CalibratedProfile).theta ?? IDENTITY_THETA;
}

/** §6.7: `generateManifest(calibrated, A, B, seed) -> Manifest`. */
export function generateManifest(
  profile: KinematicProfile | CalibratedProfile,
  a: Point,
  b: Point,
  seed: string,
  opts: GenerateOptions = {},
): Manifest {
  return generate(profile, a, b, seed, opts).manifest;
}

export function generate(
  profile: KinematicProfile | CalibratedProfile,
  a: Point,
  b: Point,
  seed: string,
  opts: GenerateOptions = {},
): GenerateResult {
  const rng = new Rng(seed);
  const theta = thetaOf(profile);
  const g = profile.geometry;

  // ---- Stage A: geometry -------------------------------------------------
  const frame = chordFrame(a, b);
  if (!(frame.L > 0)) throw new Error('generate: A and B coincide; there is no gesture to make');

  const a1 = rng.normal(g.control_point_1.along);
  const a2 = rng.normal(g.control_point_2.along);

  // The two perpendicular offsets are drawn as a correlated pair (Cholesky of a
  // 2x2 bivariate normal). Independent draws put opposite signs on them often
  // enough to make a fifth of the population bow into an S — a shape no hand
  // produces, and one that quietly costs a percent of path efficiency.
  const r = Math.min(0.999, Math.max(-0.999, g.control_point_perp_correlation ?? 0));
  const z1 = rng.gaussian(0, 1);
  const z2 = rng.gaussian(0, 1);
  const b1 = g.control_point_1.perp.mu + g.control_point_1.perp.sigma * z1;
  const b2 =
    g.control_point_2.perp.mu +
    g.control_point_2.perp.sigma * (r * z1 + Math.sqrt(1 - r * r) * z2);

  // Flip BOTH with p = 0.5, per gesture. Keeping the sign fixed produces a
  // population of paths that all bow the same way — an obvious signature, and
  // one of the named failure modes in §10.
  const bow: 1 | -1 = rng.bool() ? 1 : -1;

  const c1 = fromChordFrac(frame, a1, bow * b1);
  const c2 = fromChordFrac(frame, a2, bow * b2);

  // A constrained path replaces the two-endpoint Bezier, and only then. The
  // straight-reach branch is left exactly as it was: it is what every
  // Experiment 01 number was measured on, and a "harmless" refactor of it would
  // silently invalidate the calibrated theta on disk.
  const via = opts.via ?? [];
  const constrained = via.length > 0;
  const poly = constrained ? new PolyBezierLut([a, ...via, b]) : null;
  const lut = poly ? null : new ArcLut({ p0: a, c1, c2, p3: b });
  const arcLength = Math.max(1e-6, (poly ?? lut!).length);

  const driftAmp =
    frame.L *
    Math.max(0, rng.normal(g.drift.amplitude_frac_chord, 0, 0.5)) *
    Math.max(0, theta.kappa_drift);
  const drift = makeDrift(rng, {
    amplitudePx: driftAmp,
    harmonics: g.drift.n_harmonics,
    anchorEndpoints: opts.anchorEndpoints !== false,
  });

  // Drift is part of the geometry (§6.2), so its curvature contribution is
  // measured by the analyser along with everything else. It is applied here,
  // before any timing exists — never bolted on after emission.
  const pointAt = (s: number): Point => {
    const d = drift(clampUnit(s / arcLength));
    if (poly) {
      // Local normal: on an arc, the chord normal points somewhere else
      // entirely, and drifting along it would pull the pointer off the widget
      // in exactly the way this branch exists to prevent.
      const p = poly.pointAt(s);
      const t = poly.tangentAt(s);
      return { x: p.x + d * -t.y, y: p.y + d * t.x };
    }
    const p = lut!.pointAt(s);
    return { x: p.x + d * frame.nx, y: p.y + d * frame.ny };
  };

  // ---- Stage B: timing ---------------------------------------------------
  const schedule = buildSchedule(rng, profile, theta, arcLength, frame.L);
  const sProfile = integrateSchedule(schedule);

  // ---- Stages C and D: emission and sensor -------------------------------
  const samples = emitSamples(rng, {
    sProfile,
    pointAt,
    intervals: profile.timing.sample_interval_ms,
    tremorSigmaPx: Math.max(0, profile.noise.tremor_px.sigma * Math.max(0, theta.kappa_tremor)),
    tremorMode: opts.tremorMode ?? 'white',
    tremorHz: profile.noise.tremor_hz,
    quantization: opts.quantization ?? profile.noise.quantization,
  });

  return {
    manifest: {
      samples,
      seed,
      profile_id: profile.metadata.profile_id,
      gesture: profile.metadata.gesture,
    },
    internals: {
      schedule,
      arc_length_px: arcLength,
      chord_px: frame.L,
      drift_amplitude_px: driftAmp,
      control_points: { c1, c2 },
      bow_sign: bow,
    },
  };
}

function clampUnit(v: number): number {
  return Math.min(1, Math.max(0, v));
}
