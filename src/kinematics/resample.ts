/**
 * Uniform-grid resampling with PCHIP (PIE §4.2 step 2).
 *
 * Pointer events arrive unevenly spaced. Differentiating them directly is
 * dominated by quantisation noise, so the analyser first puts the signal on a
 * uniform 125 Hz grid.
 *
 * PCHIP (Fritsch-Carlson monotone cubic Hermite), *not* a natural cubic spline:
 * a natural spline overshoots on the plateaus at movement start and end and
 * invents acceleration that was never in the data. PCHIP's slope limiter makes
 * overshoot impossible between two samples.
 */

import type { Sample } from '../types.js';

/** Uniform analysis grid. 8 ms = 125 Hz (§4.2). */
export const GRID_MS = 8;

export type Grid = {
  /** ms, uniform spacing `dt_ms`, t[0] === samples[0].t */
  t: Float64Array;
  x: Float64Array;
  y: Float64Array;
  dt_ms: number;
};

/**
 * Step 1 of the pipeline: drop non-advancing samples and sort.
 * Throws if fewer than two usable samples remain.
 */
export function dedupeAndSort(samples: readonly Sample[]): Sample[] {
  const sorted = [...samples].sort((a, b) => a.t - b.t);
  const out: Sample[] = [];
  for (const s of sorted) {
    if (!Number.isFinite(s.t) || !Number.isFinite(s.x) || !Number.isFinite(s.y)) continue;
    // Drop samples with dt <= 0 relative to the last kept sample.
    if (out.length > 0 && s.t - out[out.length - 1].t <= 0) continue;
    out.push({ x: s.x, y: s.y, t: s.t });
  }
  if (out.length < 2) {
    throw new Error(`dedupeAndSort: need >= 2 strictly increasing samples, got ${out.length}`);
  }
  for (let i = 1; i < out.length; i++) {
    if (!(out[i].t > out[i - 1].t)) {
      throw new Error('dedupeAndSort: post-condition failed, t is not strictly increasing');
    }
  }
  return out;
}

/**
 * Fritsch-Carlson slopes for monotone cubic interpolation.
 * `xs` must be strictly increasing.
 */
export function pchipSlopes(xs: readonly number[], ys: readonly number[]): number[] {
  const n = xs.length;
  if (n !== ys.length) throw new Error('pchipSlopes: length mismatch');
  if (n === 2) {
    const s = (ys[1] - ys[0]) / (xs[1] - xs[0]);
    return [s, s];
  }
  const h: number[] = new Array(n - 1);
  const delta: number[] = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    h[i] = xs[i + 1] - xs[i];
    if (!(h[i] > 0)) throw new Error('pchipSlopes: xs must be strictly increasing');
    delta[i] = (ys[i + 1] - ys[i]) / h[i];
  }

  const d: number[] = new Array(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    if (delta[i - 1] * delta[i] <= 0) {
      d[i] = 0; // local extremum: flatten so the interpolant cannot overshoot
    } else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      d[i] = (w1 + w2) / (w1 / delta[i - 1] + w2 / delta[i]);
    }
  }
  d[0] = endpointSlope(h[0], h[1], delta[0], delta[1]);
  d[n - 1] = endpointSlope(h[n - 2], h[n - 3], delta[n - 2], delta[n - 3]);
  return d;
}

/** One-sided three-point slope with the standard Fritsch-Carlson limiter. */
function endpointSlope(h0: number, h1: number, d0: number, d1: number): number {
  let s = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1);
  if (s * d0 <= 0) {
    s = 0;
  } else if (d0 * d1 <= 0 && Math.abs(s) > Math.abs(3 * d0)) {
    s = 3 * d0;
  }
  return s;
}

/** Evaluate a PCHIP interpolant built from (xs, ys, slopes) at `q`. Clamps outside the domain. */
export function pchipEvalAt(
  xs: readonly number[],
  ys: readonly number[],
  d: readonly number[],
  q: number,
  hintIndex = 0,
): { value: number; index: number } {
  const n = xs.length;
  if (q <= xs[0]) return { value: ys[0], index: 0 };
  if (q >= xs[n - 1]) return { value: ys[n - 1], index: n - 2 };

  // Walk forward from the hint; callers evaluate on an increasing grid so this
  // is O(1) amortised.
  let i = Math.min(Math.max(hintIndex, 0), n - 2);
  while (i > 0 && q < xs[i]) i--;
  while (i < n - 2 && q >= xs[i + 1]) i++;

  const h = xs[i + 1] - xs[i];
  const s = (q - xs[i]) / h;
  const s2 = s * s;
  const s3 = s2 * s;
  // Hermite basis
  const h00 = 2 * s3 - 3 * s2 + 1;
  const h10 = s3 - 2 * s2 + s;
  const h01 = -2 * s3 + 3 * s2;
  const h11 = s3 - s2;
  const value = h00 * ys[i] + h10 * h * d[i] + h01 * ys[i + 1] + h11 * h * d[i + 1];
  return { value, index: i };
}

/** Interpolate (xs, ys) onto `queries` with PCHIP. */
export function pchip(
  xs: readonly number[],
  ys: readonly number[],
  queries: readonly number[] | Float64Array,
): Float64Array {
  const d = pchipSlopes(xs, ys);
  const out = new Float64Array(queries.length);
  let hint = 0;
  for (let k = 0; k < queries.length; k++) {
    const r = pchipEvalAt(xs, ys, d, queries[k], hint);
    hint = r.index;
    out[k] = r.value;
  }
  return out;
}

/**
 * Resample a de-duplicated sample list onto a uniform grid.
 * The grid starts at `samples[0].t` and never extrapolates past the last sample.
 */
export function resampleUniform(samples: readonly Sample[], dtMs: number = GRID_MS): Grid {
  const clean = dedupeAndSort(samples);
  const ts = clean.map((s) => s.t);
  const xsIn = clean.map((s) => s.x);
  const ysIn = clean.map((s) => s.y);

  const t0 = ts[0];
  const t1 = ts[ts.length - 1];
  const span = t1 - t0;
  const n = Math.max(2, Math.floor(span / dtMs) + 1);

  const t = new Float64Array(n);
  for (let i = 0; i < n; i++) t[i] = t0 + i * dtMs;

  return {
    t,
    x: pchip(ts, xsIn, t),
    y: pchip(ts, ysIn, t),
    dt_ms: dtMs,
  };
}
