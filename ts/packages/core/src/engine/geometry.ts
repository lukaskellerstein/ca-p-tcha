/**
 * Geometry: cubic Bezier, arc-length reparameterisation, and drift (PIE §6.2).
 *
 * Shared deliberately between the fitter and the generator. If the fitter
 * measured control points against one curve definition and the generator drew
 * another, the round-trip test would pass against the wrong baseline.
 */

import type { Point } from '../types.js';
import type { Rng } from './prng.js';

export type Bezier = { p0: Point; c1: Point; c2: Point; p3: Point };

export function bezierAt(b: Bezier, t: number): Point {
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

export function bezierDeriv(b: Bezier, t: number): Point {
  const mt = 1 - t;
  return {
    x: 3 * mt * mt * (b.c1.x - b.p0.x) + 6 * mt * t * (b.c2.x - b.c1.x) + 3 * t * t * (b.p3.x - b.c2.x),
    y: 3 * mt * mt * (b.c1.y - b.p0.y) + 6 * mt * t * (b.c2.y - b.c1.y) + 3 * t * t * (b.p3.y - b.c2.y),
  };
}

export function bezierDeriv2(b: Bezier, t: number): Point {
  const mt = 1 - t;
  return {
    x: 6 * mt * (b.c2.x - 2 * b.c1.x + b.p0.x) + 6 * t * (b.p3.x - 2 * b.c2.x + b.c1.x),
    y: 6 * mt * (b.c2.y - 2 * b.c1.y + b.p0.y) + 6 * t * (b.p3.y - 2 * b.c2.y + b.c1.y),
  };
}

/** Chord-aligned frame: origin at A, u along A->B, n = u rotated +90 degrees. */
export type ChordFrame = { a: Point; b: Point; ux: number; uy: number; nx: number; ny: number; L: number };

export function chordFrame(a: Point, b: Point): ChordFrame {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L = Math.hypot(dx, dy);
  const ux = L > 0 ? dx / L : 1;
  const uy = L > 0 ? dy / L : 0;
  // rot90(u) = (-uy, ux)
  return { a, b, ux, uy, nx: -uy, ny: ux, L };
}

/** World point -> (along, perp) as fractions of the chord length. */
export function toChordFrac(f: ChordFrame, p: Point): { along: number; perp: number } {
  const dx = p.x - f.a.x;
  const dy = p.y - f.a.y;
  return { along: (dx * f.ux + dy * f.uy) / f.L, perp: (dx * f.nx + dy * f.ny) / f.L };
}

/** (along, perp) fractions of chord -> world point. */
export function fromChordFrac(f: ChordFrame, along: number, perp: number): Point {
  return {
    x: f.a.x + f.L * (along * f.ux + perp * f.nx),
    y: f.a.y + f.L * (along * f.uy + perp * f.ny),
  };
}

// ---------------------------------------------------------------------------
// Arc-length lookup
// ---------------------------------------------------------------------------

/** Number of samples in the arc-length table (§6.2). */
export const ARC_LUT_SAMPLES = 512;

/**
 * Maps distance-along-the-curve to a point.
 *
 * Parameterising by the Bezier's own `t` instead of arc length silently couples
 * geometry to speed: |dP/dt| varies along the curve, so you end up with a
 * velocity profile you did not choose.
 *
 * Queries outside [0, length] extrapolate along the terminal tangent. That is
 * what makes overshoot representable: the timing stage is allowed to push `s`
 * past the end of the path and pull it back.
 */
export class ArcLut {
  readonly ts: Float64Array;
  readonly ss: Float64Array;
  readonly length: number;
  private readonly bez: Bezier;

  constructor(bez: Bezier, n: number = ARC_LUT_SAMPLES) {
    this.bez = bez;
    this.ts = new Float64Array(n);
    this.ss = new Float64Array(n);
    let acc = 0;
    let prev = bezierAt(bez, 0);
    this.ts[0] = 0;
    this.ss[0] = 0;
    for (let i = 1; i < n; i++) {
      const t = i / (n - 1);
      const p = bezierAt(bez, t);
      acc += Math.hypot(p.x - prev.x, p.y - prev.y);
      this.ts[i] = t;
      this.ss[i] = acc;
      prev = p;
    }
    this.length = acc;
  }

  /** Bezier parameter at arc length `s`. Not clamped; see `pointAt`. */
  tAt(s: number): number {
    const n = this.ss.length;
    if (s <= 0) return 0;
    if (s >= this.length) return 1;
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.ss[mid] <= s) lo = mid;
      else hi = mid;
    }
    const span = this.ss[hi] - this.ss[lo];
    const f = span > 0 ? (s - this.ss[lo]) / span : 0;
    return this.ts[lo] + f * (this.ts[hi] - this.ts[lo]);
  }

  pointAt(s: number): Point {
    if (s >= 0 && s <= this.length) return bezierAt(this.bez, this.tAt(s));
    // Extrapolate along the terminal tangent so overshoot is representable.
    const atEnd = s > this.length;
    const t = atEnd ? 1 : 0;
    const p = bezierAt(this.bez, t);
    const d = bezierDeriv(this.bez, t);
    const m = Math.hypot(d.x, d.y) || 1;
    const excess = atEnd ? s - this.length : s;
    return { x: p.x + (d.x / m) * excess, y: p.y + (d.y / m) * excess };
  }
}

// ---------------------------------------------------------------------------
// Constrained paths (spec 03 §4.2)
// ---------------------------------------------------------------------------

/** What Stage A hands the rest of the pipeline: a path parameterised by arc length. */
export interface CurveLut {
  readonly length: number;
  pointAt(s: number): Point;
  /** Unit tangent at arc length `s`. */
  tangentAt(s: number): Point;
}

/** ArcLut is the two-endpoint case of a CurveLut. */
export function tangentOfArcLut(lut: ArcLut, s: number, bez: Bezier): Point {
  const d = bezierDeriv(bez, lut.tAt(Math.max(0, Math.min(lut.length, s))));
  const m = Math.hypot(d.x, d.y) || 1;
  return { x: d.x / m, y: d.y / m };
}

/**
 * A C1-continuous chain of cubic Beziers through a list of waypoints.
 *
 * The rotation dial needs it (§4.2): a hand on a knob travels along the arc, and
 * a single Bezier between the two endpoints cuts the chord — leaving the dial
 * entirely, which is both impossible for a hand and an immediate tell. The
 * waypoints come from the widget's geometry, never from the agent.
 *
 * Catmull-Rom tangents rather than a fitted spline: the waypoints are *on* the
 * intended path by construction, so there is nothing to fit, and Catmull-Rom
 * passes through every one of them with continuous tangents. The chain is then
 * sampled into one arc-length table so the timing stage sees exactly the same
 * interface a straight reach gives it.
 */
export class PolyBezierLut implements CurveLut {
  private readonly xs: Float64Array;
  private readonly ys: Float64Array;
  private readonly ss: Float64Array;
  readonly length: number;

  constructor(points: readonly Point[], samplesPerSegment = 128) {
    if (points.length < 2) throw new Error('PolyBezierLut: need at least two points');
    const segments = catmullRomSegments(points);
    const n = segments.length * samplesPerSegment + 1;
    this.xs = new Float64Array(n);
    this.ys = new Float64Array(n);
    this.ss = new Float64Array(n);

    let k = 0;
    let acc = 0;
    let prev = bezierAt(segments[0], 0);
    this.xs[0] = prev.x;
    this.ys[0] = prev.y;
    this.ss[0] = 0;
    k++;

    for (const seg of segments) {
      for (let i = 1; i <= samplesPerSegment; i++) {
        const p = bezierAt(seg, i / samplesPerSegment);
        acc += Math.hypot(p.x - prev.x, p.y - prev.y);
        this.xs[k] = p.x;
        this.ys[k] = p.y;
        this.ss[k] = acc;
        prev = p;
        k++;
      }
    }
    this.length = acc;
  }

  private indexAt(s: number): { i: number; f: number } {
    const n = this.ss.length;
    if (s <= 0) return { i: 0, f: 0 };
    if (s >= this.length) return { i: n - 2, f: 1 };
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.ss[mid] <= s) lo = mid;
      else hi = mid;
    }
    const span = this.ss[hi] - this.ss[lo];
    return { i: lo, f: span > 0 ? (s - this.ss[lo]) / span : 0 };
  }

  pointAt(s: number): Point {
    // Outside the path, extrapolate along the terminal tangent — the same
    // contract ArcLut offers, and what makes overshoot representable.
    if (s < 0 || s > this.length) {
      const atEnd = s > this.length;
      const base = atEnd
        ? { x: this.xs[this.xs.length - 1], y: this.ys[this.ys.length - 1] }
        : { x: this.xs[0], y: this.ys[0] };
      const t = this.tangentAt(atEnd ? this.length : 0);
      const excess = atEnd ? s - this.length : s;
      return { x: base.x + t.x * excess, y: base.y + t.y * excess };
    }
    const { i, f } = this.indexAt(s);
    return {
      x: this.xs[i] + f * (this.xs[i + 1] - this.xs[i]),
      y: this.ys[i] + f * (this.ys[i + 1] - this.ys[i]),
    };
  }

  tangentAt(s: number): Point {
    const { i } = this.indexAt(Math.max(0, Math.min(this.length, s)));
    const dx = this.xs[i + 1] - this.xs[i];
    const dy = this.ys[i + 1] - this.ys[i];
    const m = Math.hypot(dx, dy) || 1;
    return { x: dx / m, y: dy / m };
  }
}

/** Catmull-Rom control points, endpoint-duplicated at both ends. */
function catmullRomSegments(pts: readonly Point[]): Bezier[] {
  const p = [pts[0], ...pts, pts[pts.length - 1]];
  const out: Bezier[] = [];
  for (let i = 1; i < p.length - 2; i++) {
    const p0 = p[i - 1];
    const p1 = p[i];
    const p2 = p[i + 1];
    const p3 = p[i + 2];
    out.push({
      p0: p1,
      c1: { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 },
      c2: { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 },
      p3: p2,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Drift
// ---------------------------------------------------------------------------

/**
 * Smooth low-frequency perpendicular deviation as a function of normalised arc
 * length (§6.2):
 *
 *     d(sigma) = A * sum_{k=1..K} (1/k) sin(2 pi k sigma + phi_k)
 *
 * DELIBERATE DEVIATION FROM THE SPEC AS WRITTEN: the raw sum is non-zero at
 * sigma = 0 and 1, so it displaces both endpoints by up to ~1.8*A. For a drag
 * that has to land on a slider handle that is a targeting error, not realism.
 * With `anchorEndpoints` (the default) the linear ramp between d(0) and d(1) is
 * subtracted, which preserves the harmonic content and the curvature it
 * contributes while pinning the gesture to A and B. Set it false to get the
 * literal formula.
 */
export type DriftFn = (sigma: number) => number;

export function makeDrift(
  rng: Rng,
  args: { amplitudePx: number; harmonics: number; anchorEndpoints?: boolean },
): DriftFn {
  const K = Math.max(0, Math.round(args.harmonics));
  const anchor = args.anchorEndpoints !== false;
  const phases: number[] = [];
  for (let k = 0; k < K; k++) phases.push(rng.uniform(0, 2 * Math.PI));

  const raw = (sigma: number): number => {
    let acc = 0;
    for (let k = 1; k <= K; k++) acc += (1 / k) * Math.sin(2 * Math.PI * k * sigma + phases[k - 1]);
    return args.amplitudePx * acc;
  };

  if (!anchor) return raw;
  const d0 = raw(0);
  const d1 = raw(1);
  return (sigma: number) => raw(sigma) - ((1 - sigma) * d0 + sigma * d1);
}

// ---------------------------------------------------------------------------
// Bezier fitting (used by the capture fitter)
// ---------------------------------------------------------------------------

/**
 * Least-squares fit of C1/C2 with the endpoints pinned, with Newton
 * reparameterisation.
 *
 * The initial parameterisation is arc-length fraction. That is only an
 * approximation of the Bezier's own parameter, so leaving it there biases the
 * control points systematically — hence the reparameterisation rounds.
 */
export function fitCubicBezier(
  pts: readonly Point[],
  uInit: readonly number[],
  rounds = 4,
): { bez: Bezier; u: number[]; rms: number } {
  if (pts.length < 4) throw new Error('fitCubicBezier: need >= 4 points');
  const p0 = pts[0];
  const p3 = pts[pts.length - 1];
  let u = Array.from(uInit);
  let bez: Bezier = { p0, c1: p0, c2: p3, p3 };

  for (let round = 0; round < rounds; round++) {
    bez = solveControlPoints(pts, u, p0, p3);
    if (round < rounds - 1) u = reparameterize(bez, pts, u);
  }
  return { bez, u, rms: rmsError(bez, pts, u) };
}

function solveControlPoints(
  pts: readonly Point[],
  u: readonly number[],
  p0: Point,
  p3: Point,
): Bezier {
  let c11 = 0;
  let c12 = 0;
  let c22 = 0;
  let x1 = 0;
  let y1 = 0;
  let x2 = 0;
  let y2 = 0;

  for (let i = 0; i < pts.length; i++) {
    const t = u[i];
    const mt = 1 - t;
    const b0 = mt * mt * mt;
    const b1 = 3 * mt * mt * t;
    const b2 = 3 * mt * t * t;
    const b3 = t * t * t;
    const rx = pts[i].x - (b0 * p0.x + b3 * p3.x);
    const ry = pts[i].y - (b0 * p0.y + b3 * p3.y);
    c11 += b1 * b1;
    c12 += b1 * b2;
    c22 += b2 * b2;
    x1 += b1 * rx;
    y1 += b1 * ry;
    x2 += b2 * rx;
    y2 += b2 * ry;
  }

  const det = c11 * c22 - c12 * c12;
  if (Math.abs(det) < 1e-12) {
    // Degenerate support (e.g. all points at one parameter): fall back to the
    // Wu/Barsky heuristic of thirds.
    return {
      p0,
      c1: { x: p0.x + (p3.x - p0.x) / 3, y: p0.y + (p3.y - p0.y) / 3 },
      c2: { x: p0.x + (2 * (p3.x - p0.x)) / 3, y: p0.y + (2 * (p3.y - p0.y)) / 3 },
      p3,
    };
  }
  return {
    p0,
    c1: { x: (c22 * x1 - c12 * x2) / det, y: (c22 * y1 - c12 * y2) / det },
    c2: { x: (c11 * x2 - c12 * x1) / det, y: (c11 * y2 - c12 * y1) / det },
    p3,
  };
}

function reparameterize(bez: Bezier, pts: readonly Point[], u: readonly number[]): number[] {
  return u.map((t, i) => {
    const q = bezierAt(bez, t);
    const d1 = bezierDeriv(bez, t);
    const d2 = bezierDeriv2(bez, t);
    const dx = q.x - pts[i].x;
    const dy = q.y - pts[i].y;
    const num = dx * d1.x + dy * d1.y;
    const den = d1.x * d1.x + d1.y * d1.y + dx * d2.x + dy * d2.y;
    if (Math.abs(den) < 1e-12) return t;
    const next = t - num / den;
    return Math.min(1, Math.max(0, next));
  });
}

function rmsError(bez: Bezier, pts: readonly Point[], u: readonly number[]): number {
  let acc = 0;
  for (let i = 0; i < pts.length; i++) {
    const q = bezierAt(bez, u[i]);
    acc += (q.x - pts[i].x) ** 2 + (q.y - pts[i].y) ** 2;
  }
  return Math.sqrt(acc / pts.length);
}
