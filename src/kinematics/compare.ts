/**
 * Path comparison. Used by the uniqueness assertions (§6.7) and by the lab's
 * delivery check (§8.2) to say how far two gestures are from each other.
 */

import type { Sample } from '../types.js';

/**
 * Discrete Frechet distance (Eiter & Mannila, 1994).
 *
 * The "dog-walking" distance: the shortest leash that lets both walkers
 * traverse their polylines forwards. Unlike a mean separation it cannot be
 * fooled by two paths that agree everywhere except one excursion.
 */
export function discreteFrechet(p: readonly Sample[], q: readonly Sample[]): number {
  const n = p.length;
  const m = q.length;
  if (n === 0 || m === 0) return Infinity;

  const d = (i: number, j: number) => Math.hypot(p[i].x - q[j].x, p[i].y - q[j].y);

  // Rolling two-row DP: the full n x m table is unnecessary and large.
  let prev = new Float64Array(m);
  let curr = new Float64Array(m);

  prev[0] = d(0, 0);
  for (let j = 1; j < m; j++) prev[j] = Math.max(prev[j - 1], d(0, j));

  for (let i = 1; i < n; i++) {
    curr[0] = Math.max(prev[0], d(i, 0));
    for (let j = 1; j < m; j++) {
      const best = Math.min(prev[j], prev[j - 1], curr[j - 1]);
      curr[j] = Math.max(best, d(i, j));
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  return prev[m - 1];
}

/** Linear interpolation of a sample list at a given time. */
export function sampleAt(samples: readonly Sample[], t: number): { x: number; y: number } {
  if (samples.length === 0) return { x: NaN, y: NaN };
  if (t <= samples[0].t) return { x: samples[0].x, y: samples[0].y };
  const last = samples[samples.length - 1];
  if (t >= last.t) return { x: last.x, y: last.y };
  let lo = 0;
  let hi = samples.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const span = samples[hi].t - samples[lo].t;
  const f = span > 0 ? (t - samples[lo].t) / span : 0;
  return {
    x: samples[lo].x + (samples[hi].x - samples[lo].x) * f,
    y: samples[lo].y + (samples[hi].y - samples[lo].y) * f,
  };
}

/**
 * Mean Euclidean separation of two gestures, compared at matching *fractions*
 * of their durations. Two gestures of different lengths have no natural
 * point-to-point pairing, so normalised time is the fairest one available.
 */
export function meanPointSeparation(
  p: readonly Sample[],
  q: readonly Sample[],
  steps = 128,
): number {
  if (p.length < 2 || q.length < 2) return NaN;
  const tp = p[p.length - 1].t;
  const tq = q[q.length - 1].t;
  let acc = 0;
  for (let i = 0; i < steps; i++) {
    const f = i / (steps - 1);
    const a = sampleAt(p, f * tp);
    const b = sampleAt(q, f * tq);
    acc += Math.hypot(a.x - b.x, a.y - b.y);
  }
  return acc / steps;
}

/** Exact coordinate-sequence equality, for the "no two paths are identical" guardrail. */
export function sameCoordinateSequence(p: readonly Sample[], q: readonly Sample[]): boolean {
  if (p.length !== q.length) return false;
  for (let i = 0; i < p.length; i++) {
    if (p[i].x !== q[i].x || p[i].y !== q[i].y) return false;
  }
  return true;
}
