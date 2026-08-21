/**
 * Descriptive statistics (PIE §2 `kinematics/stats.ts`). No I/O, no randomness.
 *
 * Everything here operates on plain number arrays and is shared by the fitter,
 * the calibrator and the validator, so that "mu" means exactly one thing across
 * the whole repo.
 */

export type Numeric = ArrayLike<number> & Iterable<number>;

function toSorted(xs: Numeric): number[] {
  const out = Array.from(xs).filter((v) => Number.isFinite(v));
  out.sort((a, b) => a - b);
  return out;
}

export function mean(xs: Numeric): number {
  let s = 0;
  let n = 0;
  for (const v of xs) {
    if (!Number.isFinite(v)) continue;
    s += v;
    n++;
  }
  return n === 0 ? NaN : s / n;
}

/** Sample standard deviation (n-1). Returns 0 for a single observation. */
export function stddev(xs: Numeric): number {
  const vals: number[] = [];
  for (const v of xs) if (Number.isFinite(v)) vals.push(v);
  if (vals.length === 0) return NaN;
  if (vals.length === 1) return 0;
  const m = mean(vals);
  let acc = 0;
  for (const v of vals) acc += (v - m) * (v - m);
  return Math.sqrt(acc / (vals.length - 1));
}

/**
 * Linear-interpolated percentile, q in [0,1]. Matches numpy's default
 * ('linear') so fixtures generated elsewhere line up.
 */
export function percentile(xs: Numeric, q: number): number {
  const s = toSorted(xs);
  if (s.length === 0) return NaN;
  if (s.length === 1) return s[0];
  const pos = (s.length - 1) * Math.min(1, Math.max(0, q));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return s[lo];
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

export function median(xs: Numeric): number {
  return percentile(xs, 0.5);
}

export function min(xs: Numeric): number {
  let m = Infinity;
  for (const v of xs) if (Number.isFinite(v) && v < m) m = v;
  return m === Infinity ? NaN : m;
}

export function max(xs: Numeric): number {
  let m = -Infinity;
  for (const v of xs) if (Number.isFinite(v) && v > m) m = v;
  return m === -Infinity ? NaN : m;
}

export function dist(xs: Numeric): { mu: number; sigma: number } {
  return { mu: mean(xs), sigma: stddev(xs) };
}

export function distP(
  xs: Numeric,
): { mu: number; sigma: number; p05: number; p50: number; p95: number } {
  return {
    mu: mean(xs),
    sigma: stddev(xs),
    p05: percentile(xs, 0.05),
    p50: percentile(xs, 0.5),
    p95: percentile(xs, 0.95),
  };
}

export type Histogram = { edges: number[]; counts: number[] };

export function histogram(xs: Numeric, bins: number, lo?: number, hi?: number): Histogram {
  const a = lo ?? min(xs);
  const b = hi ?? max(xs);
  const edges: number[] = [];
  const counts = new Array<number>(bins).fill(0);
  const width = (b - a) / bins;
  for (let i = 0; i <= bins; i++) edges.push(a + i * width);
  if (!(width > 0)) return { edges, counts };
  for (const v of xs) {
    if (!Number.isFinite(v)) continue;
    let k = Math.floor((v - a) / width);
    if (k < 0) k = 0;
    if (k >= bins) k = bins - 1;
    counts[k]++;
  }
  return { edges, counts };
}

/** Wilson score interval for a binomial proportion (§8.4). */
export function wilson(successes: number, total: number, z = 1.96): { lo: number; hi: number } {
  if (total === 0) return { lo: 0, hi: 1 };
  const p = successes / total;
  const denom = 1 + (z * z) / total;
  const centre = p + (z * z) / (2 * total);
  const spread = z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total));
  return { lo: Math.max(0, (centre - spread) / denom), hi: Math.min(1, (centre + spread) / denom) };
}
