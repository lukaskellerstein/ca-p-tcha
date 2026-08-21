/**
 * Savitzky-Golay smoothing and differentiation on a uniform grid (PIE §4.2 step 3).
 *
 * SG fits a local polynomial by least squares and reads the derivative off its
 * coefficients. That is far better conditioned than differencing-then-smoothing,
 * which amplifies quantisation noise before suppressing it.
 *
 * Boundary handling: instead of padding the signal (which invents data), the
 * edge windows are anchored at the edge and the fitted polynomial is *evaluated
 * off-centre*. That is the textbook treatment and it keeps the filter's
 * frequency response honest right up to the first and last sample.
 */

/** Filter settings for the velocity / tangential-acceleration path (§4.2). */
export const SG_VEL = { window: 9, polyorder: 3 } as const;

/**
 * Filter settings for jerk (§4.2). A 3rd-order fit has a *constant* third
 * derivative over its window, so reusing SG_VEL for jerk yields a step
 * function, not a signal.
 */
export const SG_JERK = { window: 15, polyorder: 5 } as const;

export type SGOptions = {
  window: number;
  polyorder: number;
  /** Derivative order. 0 = smoothing. */
  deriv?: number;
  /** Grid spacing in the units the derivative should be expressed in. */
  h?: number;
};

/** Solve `A x = b` for multiple right-hand sides, Gaussian elimination with partial pivoting. */
function solveMulti(A: number[][], B: number[][]): number[][] {
  const n = A.length;
  const m = B[0].length;
  const M: number[][] = A.map((row, i) => [...row, ...B[i]]);

  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    if (Math.abs(M[pivot][col]) < 1e-14) throw new Error('savgol: singular normal equations');
    if (pivot !== col) {
      const tmp = M[pivot];
      M[pivot] = M[col];
      M[col] = tmp;
    }
    const p = M[col][col];
    for (let c = col; c < n + m; c++) M[col][c] /= p;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (f === 0) continue;
      for (let c = col; c < n + m; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map((row) => row.slice(n));
}

const coeffCache = new Map<string, number[][]>();

/**
 * Pseudo-inverse rows `B = (A^T A)^{-1} A^T` for a window of `window` samples
 * and a polynomial of order `polyorder`, in the local coordinate
 * `z = index - centre` (units: samples).
 *
 * `a_j = sum_k B[j][k] * y_k` are the fitted polynomial coefficients.
 */
export function sgPolyBasis(window: number, polyorder: number): number[][] {
  const key = `${window}:${polyorder}`;
  const hit = coeffCache.get(key);
  if (hit) return hit;

  if (window % 2 === 0) throw new Error('savgol: window must be odd');
  if (polyorder >= window) throw new Error('savgol: polyorder must be < window');

  const half = (window - 1) / 2;
  const p = polyorder;
  // A[k][j] = z_k^j
  const A: number[][] = [];
  for (let k = 0; k < window; k++) {
    const z = k - half;
    const row: number[] = [];
    for (let j = 0; j <= p; j++) row.push(Math.pow(z, j));
    A.push(row);
  }
  // Normal equations: (A^T A) B = A^T
  const ATA: number[][] = [];
  for (let i = 0; i <= p; i++) {
    const row: number[] = [];
    for (let j = 0; j <= p; j++) {
      let s = 0;
      for (let k = 0; k < window; k++) s += A[k][i] * A[k][j];
      row.push(s);
    }
    ATA.push(row);
  }
  const AT: number[][] = [];
  for (let i = 0; i <= p; i++) {
    const row: number[] = [];
    for (let k = 0; k < window; k++) row.push(A[k][i]);
    AT.push(row);
  }
  const B = solveMulti(ATA, AT);
  coeffCache.set(key, B);
  return B;
}

function fallingFactorial(j: number, d: number): number {
  let r = 1;
  for (let k = 0; k < d; k++) r *= j - k;
  return r;
}

/**
 * Savitzky-Golay filter / differentiator.
 *
 * @returns the `deriv`-th derivative of the fitted polynomial at every sample,
 *          expressed per unit of `h` (so pass `h` in *seconds* to get px/s).
 */
export function savgol(y: ArrayLike<number>, opts: SGOptions): Float64Array {
  const n = y.length;
  const deriv = opts.deriv ?? 0;
  const h = opts.h ?? 1;

  // Shrink the window for short signals rather than failing: an 80 ms gesture is
  // still a gesture. polyorder follows so the fit stays determined.
  let window = Math.min(opts.window, n % 2 === 0 ? n - 1 : n);
  if (window % 2 === 0) window -= 1;
  if (window < 3) window = 3;
  const polyorder = Math.min(opts.polyorder, window - 1);
  if (n < 3 || polyorder < deriv) {
    // Degenerate: not enough support to say anything about this derivative.
    return new Float64Array(n).fill(deriv === 0 ? NaN : 0);
  }

  const half = (window - 1) / 2;
  const B = sgPolyBasis(window, polyorder);
  const out = new Float64Array(n);
  const hd = Math.pow(h, deriv);

  for (let i = 0; i < n; i++) {
    let start: number;
    let z: number;
    if (i < half) {
      start = 0;
      z = i - half;
    } else if (i > n - 1 - half) {
      start = n - window;
      z = i - (n - 1 - half);
    } else {
      start = i - half;
      z = 0;
    }

    // a_j = sum_k B[j][k] * y[start + k]
    let acc = 0;
    for (let j = deriv; j <= polyorder; j++) {
      let a = 0;
      const Bj = B[j];
      for (let k = 0; k < window; k++) a += Bj[k] * y[start + k];
      acc += a * fallingFactorial(j, deriv) * Math.pow(z, j - deriv);
    }
    out[i] = acc / hd;
  }
  return out;
}
