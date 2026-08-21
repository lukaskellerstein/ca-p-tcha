/**
 * The kinematic analyser (PIE §4). This is the ruler. Everything downstream —
 * the fitter, the calibrator's loss, the round-trip test, the lab's delivery
 * check and the discriminator's feature vector — measures with this one file,
 * so that a number never means two different things in two places.
 *
 * No I/O, no randomness, no browser APIs.
 */

import type { Sample } from '../types.js';
import { GRID_MS, dedupeAndSort, pchip, resampleUniform, type Grid } from './resample.js';
import { SG_JERK, SG_VEL, savgol } from './savgol.js';
import { mean, median, percentile, stddev } from './stats.js';

/** Speed below which a sample is not "moving" (§4.2 step 5). px/s. */
export const V_MIN = 5;

/** Minimum duration of a run of `v <= V_MIN` for it to count as a pause. ms. */
export const PAUSE_MIN_MS = 40;

/**
 * Minimum path advance within the smoothing window for curvature to be
 * resolvable, px. A few sensor quantisation steps; below this the local
 * direction of the path is dither, not shape.
 */
export const CURVATURE_MIN_ARC_PX = 4;

/** Submovement peak detection (§4.2 step 6). */
export const SUBMOVEMENT_PROMINENCE_FRAC = 0.1;
export const SUBMOVEMENT_MIN_SEP_MS = 60;

export type Pause = { start_ms: number; end_ms: number; duration_ms: number };

export type Submovement = {
  /** Time of the local speed maximum, ms from trace start. */
  peak_ms: number;
  /** Time of the left boundary (the trough this submovement rises from), ms. */
  onset_ms: number;
  peak_v_px_s: number;
  /** Path length covered between the bounding troughs, px. */
  amplitude_px: number;
};

export type TraceScalars = {
  /** Span of the moving portion of the gesture: last active sample - first active sample. */
  duration_ms: number;
  /** Integral of speed over the movement window, px. Tremor- and quantisation-robust. */
  path_length_px: number;
  /** |P(last active) - P(first active)| on the smoothed path, px. */
  chord_px: number;
  path_efficiency: number;
  peak_velocity_px_s: number;
  /** (t_peak - t_first_active) / duration_ms. Human reaching is left-skewed; this is ~0.34, not 0.5. */
  time_to_peak_frac: number;
  submovement_count: number;
  /** Largest submovement's amplitude as a fraction of total path length. */
  primary_amplitude_frac: number;
  /** Onset of the first post-primary submovement as a fraction of duration. null if there is none. */
  corrective_onset_frac: number | null;
  /** max(0, max_along - L) / L, where `along` is the projection onto the chord. */
  overshoot_frac_chord: number;
  curvature_abs_mean: number;
  curvature_abs_p95: number;
  pause_count: number;
  pause_total_ms: number;
  /** Fraction of grid samples with v > V_MIN. */
  active_fraction: number;
  /** sigma of (raw grid position - SG-smoothed position) over active samples, px. */
  tremor_px_sigma: number;
  /** Dominant frequency of that residual within 2..30 Hz, or null if the band is empty. */
  tremor_hz: number | null;
  /** Statistics of the *raw* inter-sample intervals, before resampling. ms. */
  sample_interval_ms: { mu: number; sigma: number; min: number; max: number; median: number };
  /** Fraction of raw coordinates with a non-zero fractional part. */
  subpixel_fraction: number;
  raw_sample_count: number;
};

export type Kinematics = {
  grid: Grid;
  /** ms, normalised so t[0] === 0. */
  t: Float64Array;
  /** Raw resampled position (tremor and quantisation intact). */
  x: Float64Array;
  y: Float64Array;
  /** SG-smoothed position — the geometric path. */
  xs: Float64Array;
  ys: Float64Array;
  vx: Float64Array;
  vy: Float64Array;
  /** Speed, px/s. */
  v: Float64Array;
  /** Signed tangential acceleration d|v|/dt, px/s^2. Not the acceleration vector's magnitude. */
  a: Float64Array;
  /** |acceleration vector|, px/s^2. Recorded for completeness; never a fit target. */
  accel_mag: Float64Array;
  /** d^2|v|/dt^2, px/s^3. DIAGNOSTIC ONLY (§6.5). */
  jerk: Float64Array;
  /** 1/px. NaN where v <= V_MIN — curvature is undefined as v -> 0. */
  curvature: Float64Array;
  /** Cumulative arc length along the smoothed path, px. */
  s: Float64Array;
  active: Uint8Array;
  /** Index range of the moving portion: [first active sample, last active sample]. */
  win: { lo: number; hi: number };
  pauses: Pause[];
  submovements: Submovement[];
  scalars: TraceScalars;
};

export type AnalyzeOptions = {
  gridMs?: number;
  vMin?: number;
};

/**
 * Trim a trace to its moving portion, plus a small margin.
 *
 * A captured drag is bracketed by dwell — the hand rests on the handle before
 * pointerdown and settles before pointerup — while a bare generated manifest is
 * pure movement. Compared as-is, `active_fraction` alone separates the two
 * populations perfectly, and it is describing where the recording started, not
 * how the pointer moved. Any comparison of a capture against a manifest must
 * frame both the same way first.
 */
export function trimToMovement(samples: readonly Sample[], marginMs = 32): Sample[] {
  const k = analyze(samples);
  const lo = k.t[k.win.lo] - marginMs;
  const hi = k.t[k.win.hi] + marginMs;
  const base = k.grid.t[0];
  const out = samples.filter((s) => {
    const rel = s.t - base;
    return rel >= lo && rel <= hi;
  });
  if (out.length < 4) return [...samples];
  const t0 = out[0].t;
  return out.map((s) => ({ ...s, t: s.t - t0 }));
}

/** Curvature as the spec spells it: `null`, not NaN, where undefined. */
export function curvatureNullable(k: Kinematics): (number | null)[] {
  return Array.from(k.curvature, (c) => (Number.isNaN(c) ? null : c));
}

export function analyze(samples: readonly Sample[], opts: AnalyzeOptions = {}): Kinematics {
  const gridMs = opts.gridMs ?? GRID_MS;
  const vMin = opts.vMin ?? V_MIN;

  const clean = dedupeAndSort(samples);
  const grid = resampleUniform(clean, gridMs);
  const n = grid.t.length;

  // Single ms -> s conversion for the whole analyser (§3).
  const hSec = gridMs / 1000;

  const t = new Float64Array(n);
  for (let i = 0; i < n; i++) t[i] = grid.t[i] - grid.t[0];

  const xs = savgol(grid.x, { ...SG_VEL, deriv: 0 });
  const ys = savgol(grid.y, { ...SG_VEL, deriv: 0 });

  const vx = savgol(grid.x, { ...SG_VEL, deriv: 1, h: hSec });
  const vy = savgol(grid.y, { ...SG_VEL, deriv: 1, h: hSec });
  const ax = savgol(grid.x, { ...SG_VEL, deriv: 2, h: hSec });
  const ay = savgol(grid.y, { ...SG_VEL, deriv: 2, h: hSec });

  const v = new Float64Array(n);
  const accelMag = new Float64Array(n);
  const curvature = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    v[i] = Math.hypot(vx[i], vy[i]);
    accelMag[i] = Math.hypot(ax[i], ay[i]);
  }

  // a = d|v|/dt, signed scalar (§4.2). Differentiating the speed series is
  // literally the definition; the acceleration *vector's* magnitude is a
  // different, always-positive number and conflating them is a classic bug.
  const a = savgol(v, { ...SG_VEL, deriv: 1, h: hSec });
  // jerk = d^2|v|/dt^2 with the higher-order filter: a cubic fit has a constant
  // third derivative, so the velocity filter cannot represent jerk at all.
  const jerk = savgol(v, { ...SG_JERK, deriv: 2, h: hSec });

  // Activity gate. The interpolant's local derivative is not enough on its own:
  // a dwell shows up in a real event stream as a *gap* (a still pointer fires no
  // events), and PCHIP spreads whatever little motion bracketed that gap
  // smoothly across it, which the SG window then blends with the fast motion
  // next door. The result reads as 150 ms of movement that never happened, and
  // it lands squarely in `duration_ms` and `time_to_peak_frac`.
  //
  // So a sample is active only if the interpolant says it is moving AND the raw
  // interval it falls inside actually went somewhere. We never claim motion
  // inside an interval where the device reported none.
  const gapSpeed = rawGapSpeed(clean, grid.t);
  const active = new Uint8Array(n);
  for (let i = 0; i < n; i++) active[i] = v[i] > vMin && gapSpeed[i] > vMin ? 1 : 0;

  // Cumulative arc length along the SMOOTHED PATH, as a polyline.
  //
  // Not the trapezoid integral of the speed signal. The two agree to a few
  // hundredths of a pixel in the interior, but they are different objects at the
  // boundary — SG evaluates its polynomial off-centre there — and `chord` is
  // measured on (xs, ys). Mixing the two lets a 259.03 px chord sit inside a
  // 258.98 px path, i.e. a path efficiency above 1, which is geometrically
  // impossible and used to be papered over by a min(1, ...) clamp. Measuring
  // both from the same polyline makes chord <= path_length hold by the triangle
  // inequality rather than by clamping.
  const s = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    s[i] = s[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]);
  }

  // Curvature is measured with a SPATIAL ruler, not a temporal one: the path is
  // reparameterised by arc length and differentiated with respect to s.
  //
  // The formula is the same one §4.2 gives, kappa = |x' y'' - y' x''| /
  // (x'^2 + y'^2)^{3/2}; the difference is what the prime means. Differentiating
  // in time divides by v^3, so at 6 px/s — one notch above V_MIN — a half-pixel
  // of sensor noise reads as a curvature of 50 (a 0.02 px radius). Curvature is
  // a property of the *shape*, and `geometry.curvature_abs` is where the profile
  // files it, so it is measured per unit distance travelled. On a
  // constant-speed circular arc the two definitions coincide exactly at 1/R,
  // which is what the §4.3 test pins.
  const kappaOfS = curvatureAlongPath(s, xs, ys);
  const half = (SG_VEL.window - 1) / 2;
  for (let i = 0; i < n; i++) {
    // Two gates. The spec's v > V_MIN, plus a resolvability gate: the path must
    // advance at least CURVATURE_MIN_ARC_PX within the smoothing window for its
    // direction to mean anything. At 5 px/s — one notch above V_MIN — an
    // integer-quantised pointer covers 0.36 px in the 72 ms window, i.e. less
    // than one quantisation step, and the "curvature" measured there is the
    // dither pattern of the sensor. V_MIN alone lets that dominate the pooled
    // statistic by two orders of magnitude.
    const advance = s[Math.min(n - 1, i + half)] - s[Math.max(0, i - half)];
    curvature[i] =
      v[i] > vMin && advance >= CURVATURE_MIN_ARC_PX ? kappaOfS[i] : NaN;
  }

  const pauses = findPauses(t, active, PAUSE_MIN_MS);
  const submovements = findSubmovements(t, v, s, active);
  const scalars = computeScalars({
    t,
    v,
    s,
    xs,
    ys,
    gridX: grid.x,
    gridY: grid.y,
    curvature,
    active,
    pauses,
    submovements,
    rawSamples: clean,
    hSec,
  });

  return {
    grid,
    t,
    x: grid.x,
    y: grid.y,
    xs,
    ys,
    vx,
    vy,
    v,
    a,
    accel_mag: accelMag,
    jerk,
    curvature,
    s,
    active,
    win: activeWindow(active) ?? { lo: 0, hi: n - 1 },
    pauses,
    submovements,
    scalars,
  };
}

/**
 * Mean speed of the raw inter-sample interval each grid point falls inside,
 * px/s. This is the ground truth about whether the device saw motion there;
 * the interpolant only says how that motion was distributed.
 */
function rawGapSpeed(clean: readonly Sample[], gridT: Float64Array): Float64Array {
  const out = new Float64Array(gridT.length);
  let j = 0;
  for (let i = 0; i < gridT.length; i++) {
    const t = gridT[i];
    while (j < clean.length - 2 && clean[j + 1].t < t) j++;
    const a = clean[j];
    const b = clean[j + 1];
    const dt = b.t - a.t;
    out[i] = dt > 0 ? (Math.hypot(b.x - a.x, b.y - a.y) / dt) * 1000 : 0;
  }
  return out;
}

/** Number of points on the uniform arc-length grid used for curvature. */
const CURVATURE_GRID = 256;

/**
 * Curvature of the smoothed path with respect to arc length, evaluated at every
 * time index.
 *
 * The grid holds a fixed number of points regardless of path length, so the
 * SG window always spans the same *fraction* of the path (~3.5%). That is what
 * makes the measurement scale-free: the same gesture shape drawn at 200 px and
 * at 800 px reports curvatures in the exact 4:1 ratio geometry demands, rather
 * than a ratio contaminated by a fixed-size smoothing window.
 */
export function curvatureAlongPath(
  s: Float64Array,
  xs: Float64Array,
  ys: Float64Array,
  nGrid: number = CURVATURE_GRID,
): Float64Array {
  const n = s.length;
  const out = new Float64Array(n).fill(NaN);

  // s is non-decreasing but flat wherever the pointer paused; PCHIP needs a
  // strictly increasing abscissa, so pauses collapse to a single knot.
  const sk: number[] = [];
  const xk: number[] = [];
  const yk: number[] = [];
  for (let i = 0; i < n; i++) {
    if (sk.length === 0 || s[i] > sk[sk.length - 1] + 1e-9) {
      sk.push(s[i]);
      xk.push(xs[i]);
      yk.push(ys[i]);
    }
  }
  const total = sk.length > 1 ? sk[sk.length - 1] - sk[0] : 0;
  if (sk.length < 8 || !(total > 1)) return out;

  const grid = new Float64Array(nGrid);
  for (let i = 0; i < nGrid; i++) grid[i] = sk[0] + (total * i) / (nGrid - 1);
  const gx = pchip(sk, xk, grid);
  const gy = pchip(sk, yk, grid);

  const ds = total / (nGrid - 1);
  const x1 = savgol(gx, { ...SG_VEL, deriv: 1, h: ds });
  const y1 = savgol(gy, { ...SG_VEL, deriv: 1, h: ds });

  // kappa = |d(theta)/ds| on the unwrapped tangent angle. For a smooth curve
  // this is identical to |x' y'' - y' x''| / (x'^2+y'^2)^{3/2} — it is the
  // definition the formula is derived from — but it degrades gracefully. At a
  // cusp (a direction reversal, which every mid-gesture hesitation produces)
  // the differential form divides by a vanishing tangent and returns 1e2;
  // the angular form returns a large-but-finite turn rate that the resolution
  // test below can then reject honestly.
  const theta = new Float64Array(nGrid);
  let prev = Math.atan2(y1[0], x1[0]);
  let acc = prev;
  theta[0] = acc;
  for (let i = 1; i < nGrid; i++) {
    const raw = Math.atan2(y1[i], x1[i]);
    let d = raw - prev;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    acc += d;
    prev = raw;
    theta[i] = acc;
  }
  const dTheta = savgol(theta, { ...SG_VEL, deriv: 1, h: ds });

  // Resolution limit: the smoothing window spans `window * ds` of path, so a
  // radius tighter than that is not something this analyser can see. Report it
  // as undefined rather than clamping — a pile of values sitting exactly on the
  // limit would bias the pooled mean just as badly as the infinities did.
  const kappaMax = 1 / (SG_VEL.window * ds);

  const kg = new Float64Array(nGrid);
  for (let i = 0; i < nGrid; i++) {
    const k = Math.abs(dTheta[i]);
    kg[i] = k > kappaMax ? NaN : k;
  }

  for (let i = 0; i < n; i++) {
    const pos = Math.min(Math.max((s[i] - sk[0]) / ds, 0), nGrid - 1);
    const j0 = Math.floor(pos);
    const j1 = Math.min(j0 + 1, nGrid - 1);
    // NaN propagates deliberately: a time sample that lands on an unresolvable
    // stretch of path inherits "undefined".
    out[i] = kg[j0] + (kg[j1] - kg[j0]) * (pos - j0);
  }
  return out;
}

function findPauses(t: Float64Array, active: Uint8Array, minMs: number): Pause[] {
  const out: Pause[] = [];
  let i = 0;
  const n = active.length;
  while (i < n) {
    if (active[i] === 1) {
      i++;
      continue;
    }
    let j = i;
    while (j < n && active[j] === 0) j++;
    // Interior runs only: a run touching either end of the trace is dwell
    // before or after the gesture, not a pause inside it.
    const touchesStart = i === 0;
    const touchesEnd = j === n;
    const duration = t[j - 1] - t[i];
    if (!touchesStart && !touchesEnd && duration >= minMs) {
      out.push({ start_ms: t[i], end_ms: t[j - 1], duration_ms: duration });
    }
    i = j;
  }
  return out;
}

/** Indices of the first and last active sample, or null if the trace never moves. */
function activeWindow(active: Uint8Array): { lo: number; hi: number } | null {
  let lo = -1;
  let hi = -1;
  for (let i = 0; i < active.length; i++) {
    if (active[i] === 1) {
      if (lo < 0) lo = i;
      hi = i;
    }
  }
  return lo < 0 ? null : { lo, hi };
}

/**
 * Local maxima of speed with prominence >= 10% of the global peak and >= 60 ms
 * separation (§4.2 step 6).
 */
export function findSubmovements(
  t: Float64Array,
  v: Float64Array,
  s: Float64Array,
  active: Uint8Array,
): Submovement[] {
  const win = activeWindow(active);
  if (!win) return [];
  const { lo, hi } = win;
  if (hi - lo < 2) return [];

  let vPeak = 0;
  for (let i = lo; i <= hi; i++) if (v[i] > vPeak) vPeak = v[i];
  if (!(vPeak > 0)) return [];
  const minProm = SUBMOVEMENT_PROMINENCE_FRAC * vPeak;

  type Cand = { idx: number; prom: number; left: number; right: number };
  const cands: Cand[] = [];
  for (let i = lo; i <= hi; i++) {
    const prev = i > lo ? v[i - 1] : -Infinity;
    const next = i < hi ? v[i + 1] : -Infinity;
    // `>=` on one side so that a flat top still registers exactly once.
    if (!(v[i] >= prev && v[i] > next)) continue;

    // Prominence: descend on each side to the lowest point before a higher peak.
    let leftMin = v[i];
    let li = i;
    for (let k = i - 1; k >= lo; k--) {
      if (v[k] > v[i]) break;
      if (v[k] < leftMin) {
        leftMin = v[k];
        li = k;
      }
    }
    let rightMin = v[i];
    let ri = i;
    for (let k = i + 1; k <= hi; k++) {
      if (v[k] > v[i]) break;
      if (v[k] < rightMin) {
        rightMin = v[k];
        ri = k;
      }
    }
    const prom = v[i] - Math.max(leftMin, rightMin);
    if (prom >= minProm) cands.push({ idx: i, prom, left: li, right: ri });
  }

  // Enforce separation greedily, tallest first.
  cands.sort((p, q) => v[q.idx] - v[p.idx]);
  const kept: Cand[] = [];
  for (const c of cands) {
    if (kept.some((k) => Math.abs(t[k.idx] - t[c.idx]) < SUBMOVEMENT_MIN_SEP_MS)) continue;
    kept.push(c);
  }
  kept.sort((p, q) => p.idx - q.idx);

  return kept.map((c) => ({
    peak_ms: t[c.idx],
    onset_ms: t[c.left],
    peak_v_px_s: v[c.idx],
    amplitude_px: Math.max(0, s[c.right] - s[c.left]),
  }));
}

function computeScalars(args: {
  t: Float64Array;
  v: Float64Array;
  s: Float64Array;
  xs: Float64Array;
  ys: Float64Array;
  gridX: Float64Array;
  gridY: Float64Array;
  curvature: Float64Array;
  active: Uint8Array;
  pauses: Pause[];
  submovements: Submovement[];
  rawSamples: Sample[];
  hSec: number;
}): TraceScalars {
  const { t, v, s, xs, ys, gridX, gridY, curvature, active, pauses, submovements } = args;
  const n = t.length;
  const win = activeWindow(active) ?? { lo: 0, hi: n - 1 };
  const { lo, hi } = win;

  const duration = Math.max(t[hi] - t[lo], 1e-9);
  const pathLength = Math.max(s[hi] - s[lo], 1e-9);
  const chord = Math.hypot(xs[hi] - xs[lo], ys[hi] - ys[lo]);
  const pathEfficiency = Math.min(1, chord / pathLength);

  let peakV = 0;
  let peakIdx = lo;
  for (let i = lo; i <= hi; i++) {
    if (v[i] > peakV) {
      peakV = v[i];
      peakIdx = i;
    }
  }

  // Chord frame for overshoot.
  let overshoot = 0;
  if (chord > 1e-9) {
    const ux = (xs[hi] - xs[lo]) / chord;
    const uy = (ys[hi] - ys[lo]) / chord;
    let maxAlong = 0;
    for (let i = lo; i <= hi; i++) {
      const along = (xs[i] - xs[lo]) * ux + (ys[i] - ys[lo]) * uy;
      if (along > maxAlong) maxAlong = along;
    }
    overshoot = Math.max(0, maxAlong - chord) / chord;
  }

  const kAbs: number[] = [];
  for (let i = lo; i <= hi; i++) if (!Number.isNaN(curvature[i])) kAbs.push(curvature[i]);

  // Tremor amplitude: what the velocity-path smoother rejected, over the moving
  // portion. This is the sigma the generator's sensor model consumes, so it must
  // be measured against the same 72 ms window every other feature is measured
  // against.
  const resid: number[] = [];
  for (let i = lo; i <= hi; i++) {
    resid.push(gridX[i] - xs[i], gridY[i] - ys[i]);
  }
  const tremorSigma = resid.length > 2 ? stddev(resid) : 0;

  // Tremor *frequency* comes off a wider-window residual; see TREMOR_SMOOTH_WINDOW.
  const residX: number[] = [];
  const residY: number[] = [];
  const wideX = savgol(gridX, { window: TREMOR_SMOOTH_WINDOW, polyorder: 3, deriv: 0 });
  const wideY = savgol(gridY, { window: TREMOR_SMOOTH_WINDOW, polyorder: 3, deriv: 0 });
  for (let i = lo; i <= hi; i++) {
    residX.push(gridX[i] - wideX[i]);
    residY.push(gridY[i] - wideY[i]);
  }
  const tremorHz = dominantFrequencyHz(
    residX,
    residY,
    args.hSec,
    TREMOR_BAND_HZ[0],
    TREMOR_BAND_HZ[1],
  );

  // Submovement bookkeeping.
  let primaryFrac = 1;
  let correctiveOnsetFrac: number | null = null;
  if (submovements.length > 0) {
    let primary = submovements[0];
    for (const sm of submovements) if (sm.amplitude_px > primary.amplitude_px) primary = sm;
    primaryFrac = Math.min(2, primary.amplitude_px / pathLength);
    const after = submovements.filter((sm) => sm.peak_ms > primary.peak_ms);
    if (after.length > 0) {
      correctiveOnsetFrac = (after[0].onset_ms - t[lo]) / duration;
    }
  }

  // Raw-sample properties (before resampling): sampling cadence and sub-pixel-ness.
  //
  // The cadence is measured over the MOVING part only, and never across a pause.
  // A still pointer fires no events, so the dwell before pointerdown and the one
  // before pointerup each show up as a single long gap; pooling those in makes
  // `sample_interval_ms` a statement about how long the hand hesitated rather
  // than about the device's polling rate. It also has to mean the same thing
  // here as it does in the fitter, or the profile and the discriminator's
  // feature vector disagree about a field with the same name.
  const raw = args.rawSamples;
  const base = raw.length > 0 ? raw[0].t : 0;
  const winLoMs = t[lo];
  const winHiMs = t[hi];
  const intervals: number[] = [];
  for (let i = 1; i < raw.length; i++) {
    const a = raw[i - 1].t - base;
    const b = raw[i].t - base;
    if (b - a <= 0) continue;
    if (a < winLoMs || b > winHiMs) continue;
    if (pauses.some((p) => b > p.start_ms && a < p.end_ms)) continue;
    intervals.push(b - a);
  }
  let subpixel = 0;
  for (const r of raw) {
    if (!Number.isInteger(r.x) || !Number.isInteger(r.y)) subpixel++;
  }

  let activeCount = 0;
  for (let i = 0; i < n; i++) activeCount += active[i];

  return {
    duration_ms: duration,
    path_length_px: pathLength,
    chord_px: chord,
    path_efficiency: pathEfficiency,
    peak_velocity_px_s: peakV,
    time_to_peak_frac: (t[peakIdx] - t[lo]) / duration,
    submovement_count: submovements.length,
    primary_amplitude_frac: primaryFrac,
    corrective_onset_frac: correctiveOnsetFrac,
    overshoot_frac_chord: overshoot,
    curvature_abs_mean: kAbs.length ? mean(kAbs) : 0,
    curvature_abs_p95: kAbs.length ? percentile(kAbs, 0.95) : 0,
    pause_count: pauses.length,
    pause_total_ms: pauses.reduce((acc, p) => acc + p.duration_ms, 0),
    active_fraction: n > 0 ? activeCount / n : 0,
    tremor_px_sigma: tremorSigma,
    tremor_hz: tremorHz,
    sample_interval_ms: {
      mu: intervals.length ? mean(intervals) : NaN,
      sigma: intervals.length ? stddev(intervals) : NaN,
      min: intervals.length ? Math.min(...intervals) : NaN,
      max: intervals.length ? Math.max(...intervals) : NaN,
      median: intervals.length ? median(intervals) : NaN,
    },
    subpixel_fraction: raw.length ? subpixel / raw.length : 0,
    raw_sample_count: raw.length,
  };
}

/** A spectral peak must exceed the *local* floor by this factor to count as tremor. */
const TREMOR_PEAK_PROMINENCE = 2.0;

/**
 * Smoother used to isolate the tremor band, and the band itself.
 *
 * Window 21 (168 ms, ~7 Hz cutoff) rather than the 72 ms velocity window: an
 * SG(3, 9) filter passes everything below ~15 Hz into the smoothed path, so a
 * 9 Hz tremor never reaches its residual at all and the estimator ends up
 * ranking quantisation noise.
 *
 * The 5-18 Hz band is definitional rather than fitted — physiological tremor
 * lives at 8-12 Hz, and searching the whole spectrum reports whatever the
 * broadband noise floor happens to be doing. Outside the band the answer is
 * "no tremor found", which is reported as null rather than guessed at.
 */
const TREMOR_SMOOTH_WINDOW = 21;
const TREMOR_BAND_HZ: [number, number] = [5, 18];

/**
 * Frequency of the narrowband peak in the smoother's residual, or null if the
 * residual is broadband.
 *
 * The residual is mostly *quantisation* noise, which is white, and a high-pass
 * residual of white noise rises towards Nyquist — so a plain argmax reports the
 * top of the search band every time, whatever the hand was doing. Physiological
 * tremor is narrowband, so the test is prominence over the local floor (the
 * median of the periodogram), not absolute power.
 */
export function dominantFrequencyHz(
  rx: number[],
  ry: number[],
  hSec: number,
  loHz: number,
  hiHz: number,
): number | null {
  const n = rx.length;
  if (n < 16) return null;
  const fs = 1 / hSec;
  const nyquist = fs / 2;
  const hi = Math.min(hiHz, nyquist * 0.95);
  if (hi <= loHz) return null;

  const mx = mean(rx);
  const my = mean(ry);
  // Hann window to keep leakage from smearing a broad residual into a fake peak.
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));

  const steps = 128;
  const freqs: number[] = [];
  const power: number[] = [];
  for (let k = 0; k <= steps; k++) {
    const f = loHz + ((hi - loHz) * k) / steps;
    let reX = 0;
    let imX = 0;
    let reY = 0;
    let imY = 0;
    for (let i = 0; i < n; i++) {
      const ang = 2 * Math.PI * f * i * hSec;
      const c = Math.cos(ang) * w[i];
      const sn = Math.sin(ang) * w[i];
      reX += (rx[i] - mx) * c;
      imX -= (rx[i] - mx) * sn;
      reY += (ry[i] - my) * c;
      imY -= (ry[i] - my) * sn;
    }
    freqs.push(f);
    power.push(reX * reX + imX * imX + reY * reY + imY * imY);
  }

  // Local baseline, not a global one. The residual spectrum rises towards
  // Nyquist, so the band edge beats a global median by more than 2.5x on its
  // own and every trace would "find" tremor at 30 Hz.
  const half = 16;
  let bestIdx = -1;
  let bestRatio = 0;
  for (let i = 0; i < power.length; i++) {
    const lo = Math.max(0, i - half);
    const hi2 = Math.min(power.length - 1, i + half);
    const base = median(power.slice(lo, hi2 + 1));
    if (!(base > 0)) continue;
    const ratio = power[i] / base;
    if (ratio > bestRatio) {
      bestRatio = ratio;
      bestIdx = i;
    }
  }
  if (bestIdx < 0 || bestRatio < TREMOR_PEAK_PROMINENCE) return null;
  return freqs[bestIdx];
}
