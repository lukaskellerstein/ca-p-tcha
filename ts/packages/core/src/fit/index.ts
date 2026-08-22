/**
 * RawTrace[] -> KinematicProfile (PIE §5.2, §5.3).
 *
 * Everything in the emitted profile is *measured*. The illustrative numbers in
 * the spec are shape hints for fixture authors; none of them appear here.
 *
 * This lives in @pie/core rather than @pie/lab because it is pure arithmetic
 * over the analyser's output — no filesystem, no ajv, no Playwright — and
 * because the capture studio and the profile explorer have to fit with the
 * *same* code the offline `npm run fit` runs. A second in-browser implementation
 * is exactly the drift §2 exists to prevent: the profile shown next to a capture
 * would describe a fitter that exists nowhere else. Schema validation and file
 * writing stay in @pie/lab, which is where the Node-only dependencies belong.
 */

import { MIN_TRACES, RECOMMENDED_TRACES } from '../capture/requirements.js';
import { chordFrame, fitCubicBezier, toChordFrac } from '../engine/geometry.js';
import type { ChordFrame } from '../engine/geometry.js';
import { V_MIN, analyze } from '../kinematics/features.js';
import type { Kinematics } from '../kinematics/features.js';
import { dist, mean, median, percentile, stddev } from '../kinematics/stats.js';
import type { Dist, GestureKind, KinematicProfile, Point, QuantizationMode, RawTrace } from '../types.js';

export { MIN_TRACES, RECOMMENDED_TRACES };

/** Highest harmonic the drift estimator looks at. Above this it is tremor, not drift. */
const MAX_DRIFT_HARMONIC = 8;

export type TraceFit = {
  k: Kinematics;
  frame: ChordFrame;
  /** Chord-frame control points, canonicalised to bow in the +n direction. */
  cp1: { along: number; perp: number };
  cp2: { along: number; perp: number };
  bezier_rms_px: number;
  drift_amplitude_frac_chord: number;
  drift_harmonics: number;
};

export type FitReport = {
  profile: KinematicProfile;
  warnings: string[];
  fits: TraceFit[];
};

/** Fit one trace's geometry: Bezier control points plus the drift left over. */
export function fitTrace(trace: RawTrace): TraceFit {
  const k = analyze(trace.samples);
  const { lo, hi } = k.win;
  if (hi - lo < 8) {
    throw new Error(
      `fitTrace: trace has only ${hi - lo + 1} moving samples; too short to fit geometry`,
    );
  }

  const pts: Point[] = [];
  const sigma: number[] = [];
  const sSpan = Math.max(k.s[hi] - k.s[lo], 1e-9);
  for (let i = lo; i <= hi; i++) {
    pts.push({ x: k.xs[i], y: k.ys[i] });
    sigma.push((k.s[i] - k.s[lo]) / sSpan);
  }

  const frame = chordFrame(pts[0], pts[pts.length - 1]);
  const { bez, u } = fitCubicBezier(pts, sigma);

  let cp1 = toChordFrac(frame, bez.c1);
  let cp2 = toChordFrac(frame, bez.c2);

  // Canonical side (§6.2). A population fitted without this has a mu near zero
  // and a bimodal sigma; the generator instead draws the one-sided shape and
  // flips the sign with p = 0.5, which reproduces the two-sided population.
  const mirror = cp1.perp + cp2.perp < 0;
  if (mirror) {
    cp1 = { along: cp1.along, perp: -cp1.perp };
    cp2 = { along: cp2.along, perp: -cp2.perp };
  }

  // Residual perpendicular to the chord = what the Bezier could not express.
  const resid: number[] = [];
  for (let i = 0; i < pts.length; i++) {
    const q = bezierPoint(bez, u[i]);
    const dx = pts[i].x - q.x;
    const dy = pts[i].y - q.y;
    const perp = dx * frame.nx + dy * frame.ny;
    resid.push(mirror ? -perp : perp);
  }

  const drift = estimateDrift(sigma, resid, frame.L);
  return {
    k,
    frame,
    cp1,
    cp2,
    bezier_rms_px: rms(resid),
    drift_amplitude_frac_chord: drift.amplitudeFrac,
    drift_harmonics: drift.harmonics,
  };
}

function bezierPoint(b: { p0: Point; c1: Point; c2: Point; p3: Point }, t: number): Point {
  const mt = 1 - t;
  const a0 = mt * mt * mt;
  const a1 = 3 * mt * mt * t;
  const a2 = 3 * mt * t * t;
  const a3 = t * t * t;
  return {
    x: a0 * b.p0.x + a1 * b.c1.x + a2 * b.c2.x + a3 * b.p3.x,
    y: a0 * b.p0.y + a1 * b.c1.y + a2 * b.c2.y + a3 * b.p3.y,
  };
}

function rms(xs: number[]): number {
  if (xs.length === 0) return 0;
  let acc = 0;
  for (const x of xs) acc += x * x;
  return Math.sqrt(acc / xs.length);
}

/**
 * Fit `d(sigma) = A * sum_{k=1..K} (1/k) sin(2 pi k sigma + phi_k)` to the
 * residual.
 *
 * Only harmonics 1..8 are considered. Above that the residual is physiological
 * tremor, which the profile records separately in `noise` — folding it into the
 * drift amplitude would double-count it and give the generator a path that
 * wanders far more than the human's did.
 */
export function estimateDrift(
  sigma: number[],
  resid: number[],
  chordLen: number,
): { amplitudeFrac: number; harmonics: number } {
  const n = sigma.length;
  if (n < 8 || chordLen <= 0) return { amplitudeFrac: 0, harmonics: 1 };

  // Trapezoid weights over the (non-uniform) sigma grid.
  const w: number[] = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const prev = i > 0 ? sigma[i - 1] : sigma[0];
    const next = i < n - 1 ? sigma[i + 1] : sigma[n - 1];
    w[i] = (next - prev) / 2;
  }

  const amp: number[] = [];
  for (let k = 1; k <= MAX_DRIFT_HARMONIC; k++) {
    let a = 0;
    let b = 0;
    for (let i = 0; i < n; i++) {
      a += 2 * resid[i] * Math.cos(2 * Math.PI * k * sigma[i]) * w[i];
      b += 2 * resid[i] * Math.sin(2 * Math.PI * k * sigma[i]) * w[i];
    }
    amp.push(Math.hypot(a, b));
  }

  const energy = amp.map((a) => a * a);
  const total = energy.reduce((x, y) => x + y, 0);
  let harmonics = 1;
  if (total > 0) {
    let acc = 0;
    for (let i = 0; i < energy.length; i++) {
      acc += energy[i];
      if (acc >= 0.9 * total) {
        harmonics = i + 1;
        break;
      }
      harmonics = i + 1;
    }
  }
  harmonics = Math.min(5, Math.max(1, harmonics));

  // Least squares of amp_k ~= A/k over the retained harmonics.
  let num = 0;
  let den = 0;
  for (let k = 1; k <= harmonics; k++) {
    num += amp[k - 1] / k;
    den += 1 / (k * k);
  }
  const A = den > 0 ? num / den : 0;
  return { amplitudeFrac: A / chordLen, harmonics };
}

export type FitOptions = {
  /** Provenance stamp. `capture` for real human motion. */
  source?: 'capture' | 'synthetic-fixture';
  profileId?: string;
  capturedAt?: string;
  /** Throw instead of warning when there are fewer than MIN_TRACES. */
  strict?: boolean;
};

export function fitProfile(traces: readonly RawTrace[], opts: FitOptions = {}): KinematicProfile {
  return fitProfileWithReport(traces, opts).profile;
}

export function fitProfileWithReport(
  traces: readonly RawTrace[],
  opts: FitOptions = {},
): FitReport {
  const warnings: string[] = [];
  if (traces.length < MIN_TRACES) {
    throw new Error(
      `fitProfile: need >= ${MIN_TRACES} traces of the same gesture, got ${traces.length}. ` +
        'Fitting a distribution to fewer produces a sigma that is mostly sampling error.',
    );
  }
  if (traces.length < RECOMMENDED_TRACES) {
    warnings.push(
      `Only ${traces.length} traces (recommended >= ${RECOMMENDED_TRACES}); sigma estimates will be noisy.`,
    );
  }

  const gesture: GestureKind = traces[0].meta.gesture;
  for (const t of traces) {
    if (t.meta.gesture !== gesture) {
      throw new Error(
        `fitProfile: mixed gestures ("${gesture}" and "${t.meta.gesture}"). Fit one gesture type at a time.`,
      );
    }
  }
  if (new Set(traces.map((t) => t.meta.device_hint)).size > 1) {
    warnings.push('Traces come from more than one device_hint; the profile mixes input devices.');
  }
  if (traces.some((t) => !t.meta.coalesced_events_used)) {
    warnings.push(
      'At least one trace was captured without coalesced events; it may be frame-limited (~60 Hz).',
    );
  }

  const fits = traces.map((t) => fitTrace(t));
  const ks = fits.map((f) => f.k);

  // --- per-trace scalars -----------------------------------------------------
  const durations = ks.map((k) => k.scalars.duration_ms);
  const peakV = ks.map((k) => k.scalars.peak_velocity_px_s);
  const ttp = ks.map((k) => k.scalars.time_to_peak_frac);
  const subCount = ks.map((k) => k.scalars.submovement_count);
  const primaryFrac = ks.map((k) => k.scalars.primary_amplitude_frac);
  const efficiency = ks.map((k) => k.scalars.path_efficiency);
  const overshoot = ks.map((k) => k.scalars.overshoot_frac_chord);
  const pauseCounts = ks.map((k) => k.scalars.pause_count);

  const correctiveOnsets = ks
    .map((k) => k.scalars.corrective_onset_frac)
    .filter((v): v is number => v !== null);
  // A degenerate {mu: 1, sigma: 0} is a *measurement* that no corrective was
  // ever observed (onset at the very end == never), not an invented constant.
  const correctiveDist: Dist =
    correctiveOnsets.length > 0 ? dist(correctiveOnsets) : { mu: 1, sigma: 0 };
  if (correctiveOnsets.length === 0) {
    warnings.push(
      'No corrective submovements observed in any trace; timing.corrective_onset_frac is degenerate.',
    );
  }

  // --- pooled per-sample quantities ------------------------------------------
  const velocities: number[] = [];
  const accels: number[] = [];
  const jerks: number[] = [];
  const curvatures: number[] = [];
  for (const k of ks) {
    for (let i = k.win.lo; i <= k.win.hi; i++) {
      if (k.active[i] !== 1) continue;
      velocities.push(k.v[i]);
      accels.push(k.a[i]);
      jerks.push(k.jerk[i]);
      if (!Number.isNaN(k.curvature[i])) curvatures.push(k.curvature[i]);
    }
  }

  // --- sampling cadence, from the raw traces ---------------------------------
  // The analyser already isolates the moving-window cadence; see the note on
  // TraceScalars.sample_interval_ms. Recomputing it here would be a second
  // definition of the same field, which is how the profile and the
  // discriminator's feature vector drift apart.
  const allIntervals: number[] = [];
  const perTraceMedians: number[] = [];
  for (let i = 0; i < traces.length; i++) {
    const iv = movementIntervals(traces[i], ks[i]);
    if (iv.length > 0) {
      allIntervals.push(...iv);
      perTraceMedians.push(median(iv));
    }
  }
  const medianInterval = median(perTraceMedians);

  // --- pauses ----------------------------------------------------------------
  const pauseDurations: number[] = [];
  for (const k of ks) for (const p of k.pauses) pauseDurations.push(p.duration_ms);

  // --- noise -----------------------------------------------------------------
  const tremorSigmas = ks.map((k) => k.scalars.tremor_px_sigma);
  const tremorHz = ks.map((k) => k.scalars.tremor_hz).filter((v): v is number => v !== null);
  const subpixelFrac = mean(ks.map((k) => k.scalars.subpixel_fraction));
  const quantization: QuantizationMode = subpixelFrac < 0.05 ? 'integer_delta' : 'subpixel';

  const first = traces[0].meta;
  const profile: KinematicProfile = {
    schema_version: '2.0',
    metadata: {
      profile_id: opts.profileId ?? globalThis.crypto.randomUUID(),
      captured_at: opts.capturedAt ?? new Date().toISOString(),
      trace_count: traces.length,
      gesture,
      source: opts.source ?? 'capture',
      capture: {
        device_hint: first.device_hint,
        viewport: first.viewport,
        dpr: first.dpr,
        coalesced_events_used: traces.every((t) => t.meta.coalesced_events_used),
        median_sample_interval_ms: round(medianInterval, 3),
        median_chord_px: round(median(ks.map((k) => k.scalars.chord_px)), 3),
      },
      units: {
        length: 'css_px',
        time: 'ms',
        velocity: 'px/s',
        acceleration: 'px/s^2',
        jerk: 'px/s^3',
        curvature: '1/px',
      },
    },

    geometry: {
      _frame:
        'Chord-aligned. Origin at A, u = unit vector A->B, n = u rotated +90deg. Both components are ' +
        'FRACTIONS OF CHORD LENGTH |AB|, so the profile is scale-free and transfers between short and ' +
        'long drags. perp is canonicalised to the +n side; the generator flips the sign with p=0.5.',
      control_point_1: {
        along: roundDist(dist(fits.map((f) => f.cp1.along))),
        perp: roundDist(dist(fits.map((f) => f.cp1.perp))),
      },
      control_point_2: {
        along: roundDist(dist(fits.map((f) => f.cp2.along))),
        perp: roundDist(dist(fits.map((f) => f.cp2.perp))),
      },
      control_point_perp_correlation: round(
        pearson(
          fits.map((f) => f.cp1.perp),
          fits.map((f) => f.cp2.perp),
        ),
        4,
      ),
      drift: {
        amplitude_frac_chord: roundDist(dist(fits.map((f) => f.drift_amplitude_frac_chord))),
        n_harmonics: Math.round(median(fits.map((f) => f.drift_harmonics))),
      },
      path_efficiency: roundDist(dist(efficiency)),
      curvature_abs: {
        mu: round(mean(curvatures), 8),
        sigma: round(stddev(curvatures), 8),
        p95: round(percentile(curvatures, 0.95), 8),
      },
      overshoot_frac_chord: roundDist(dist(overshoot)),
    },

    timing: {
      duration_ms: roundDist(dist(durations)),
      peak_velocity_px_s: roundDist(dist(peakV)),
      time_to_peak_frac: roundDist(dist(ttp)),
      submovement_count: roundDist(dist(subCount)),
      primary_amplitude_frac: roundDist(dist(primaryFrac)),
      corrective_onset_frac: roundDist(correctiveDist),
      // Robust location/scale, not mean/stddev. Even after pauses are excluded
      // the interval distribution has a long right tail: at 10 px/s an
      // integer-quantised pointer needs 100 ms to cross a whole pixel, and no
      // event fires until it does, so the *event* rate at low speed is limited
      // by quantisation rather than by polling. What the generator needs from
      // this field is the device's polling cadence, which is the bulk of the
      // distribution; the tail re-emerges on its own in Stage D, where
      // no-op samples are suppressed exactly as a real pointer stack does.
      sample_interval_ms: {
        mu: round(median(allIntervals), 3),
        sigma: round(iqrSigma(allIntervals), 3),
        min: round(Math.max(0.5, percentile(allIntervals, 0.005)), 3),
        max: round(percentile(allIntervals, 0.995), 3),
      },
    },

    kinematics: {
      _note: `Pooled over active samples (v > ${V_MIN} px/s) across all traces.`,
      velocity_px_s: {
        mu: round(mean(velocities), 3),
        sigma: round(stddev(velocities), 3),
        p05: round(percentile(velocities, 0.05), 3),
        p50: round(percentile(velocities, 0.5), 3),
        p95: round(percentile(velocities, 0.95), 3),
      },
      tangential_accel_px_s2: {
        mu: round(mean(accels), 3),
        sigma: round(stddev(accels), 3),
        p05: round(percentile(accels, 0.05), 3),
        p95: round(percentile(accels, 0.95), 3),
      },
      jerk_px_s3: {
        mu: round(mean(jerks), 3),
        sigma: round(stddev(jerks), 3),
        _role: 'DIAGNOSTIC ONLY — never a fit target, see §6.5',
      },
    },

    noise: {
      tremor_px: { sigma: round(mean(tremorSigmas), 4) },
      tremor_hz: tremorHz.length > 0 ? roundDist(dist(tremorHz)) : { mu: 0, sigma: 0 },
      quantization,
    },

    pauses: {
      velocity_threshold_px_s: V_MIN,
      count: roundDist(dist(pauseCounts)),
      duration_ms:
        pauseDurations.length > 0 ? roundDist(dist(pauseDurations)) : { mu: 0, sigma: 0 },
    },
  };

  if (profile.metadata.capture.median_sample_interval_ms >= 12) {
    warnings.push(
      `median_sample_interval_ms = ${profile.metadata.capture.median_sample_interval_ms} (>= 12). ` +
        'The capture looks frame-limited rather than device-rate; see §5.4.',
    );
  }

  return { profile, warnings, fits };
}

/**
 * Inter-sample intervals during motion only.
 *
 * The dwell before pointerdown, the dwell before pointerup and any mid-gesture
 * hesitation all show up in a raw event stream as one long gap, because a
 * stationary pointer fires no events. Pooling those into
 * `timing.sample_interval_ms` inflates it beyond recognition — a 12 ms mean with
 * an 18 ms sigma — and then the generator draws its emission cadence from a
 * distribution whose sigma exceeds its mean. Pauses are modelled separately, by
 * `profile.pauses`; counting them here as well would double them.
 */
function movementIntervals(trace: RawTrace, k: Kinematics): number[] {
  const sorted = [...trace.samples].sort((a, b) => a.t - b.t);
  if (sorted.length < 2) return [];
  const base = sorted[0].t;
  const lo = k.t[k.win.lo];
  const hi = k.t[k.win.hi];
  const out: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1].t - base;
    const b = sorted[i].t - base;
    const dt = b - a;
    if (dt <= 0) continue;
    if (a < lo || b > hi) continue;
    if (k.pauses.some((p) => b > p.start_ms && a < p.end_ms)) continue;
    out.push(dt);
  }
  return out;
}

/** Pearson correlation coefficient. Returns 0 when either series is constant. */
function pearson(xs: number[], ys: number[]): number {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return 0;
  const mx = mean(xs);
  const my = mean(ys);
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  const den = Math.sqrt(sxx * syy);
  if (!(den > 0)) return 0;
  return Math.min(1, Math.max(-1, sxy / den));
}

/** Scale estimate from the interquartile range; 1.349 is the IQR of a standard normal. */
function iqrSigma(xs: number[]): number {
  if (xs.length < 4) return stddev(xs);
  return (percentile(xs, 0.75) - percentile(xs, 0.25)) / 1.349;
}

function round(v: number, digits: number): number {
  if (!Number.isFinite(v)) return 0;
  const f = Math.pow(10, digits);
  return Math.round(v * f) / f;
}

function roundDist(d: Dist): Dist {
  return { mu: round(d.mu, 6), sigma: round(d.sigma, 6) };
}
