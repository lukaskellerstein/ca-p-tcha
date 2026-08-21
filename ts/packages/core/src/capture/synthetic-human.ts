/**
 * A STAND-IN FOR HUMAN CAPTURE. Not part of the engine.
 *
 * PIE assumes ≥ 20 real recorded gestures (§5.2). Until someone sits down at
 * the capture app and produces them, the pipeline has nothing to fit, so this
 * module synthesises traces that can be fitted, calibrated against and
 * discriminated. Profiles derived from it are stamped
 * `metadata.source = "synthetic-fixture"` and every report says so: a lab run
 * on such a profile measures the pipeline, not a human.
 *
 * It is deliberately built on a DIFFERENT motor model from the generator:
 *
 *   generator (§6.3)  sum of minimum-jerk submovements, one Bezier for shape
 *   this module       Plamondon's Sigma-Lognormal model — a sum of lognormal
 *                     velocity strokes, each sweeping a circular arc
 *
 * If both sides used the same model the round-trip test in §6.7 would be
 * measuring `a === a` and would tell us nothing. Fitting a min-jerk generator
 * to lognormal source data is a real test of the calibration loop.
 *
 * Reference: Plamondon, R. "A kinematic theory of rapid human movements",
 * Biological Cybernetics 72 (1995).
 */

import type { DeviceHint, RawTrace, Sample } from '../types.js';
import { Rng } from '../engine/prng.js';

export type SyntheticHumanOptions = {
  /** Chord length range for the drag, px. */
  chordPx?: [number, number];
  /** Chord direction range, radians. Defaults to near-horizontal (a slider drag). */
  angleRad?: [number, number];
  start?: { x: number; y: number };
  device?: DeviceHint;
  /** Emit integer coordinates (a mouse) or fractional ones (a trackpad). */
  quantizeToIntegers?: boolean;
  viewport?: { w: number; h: number };
  dpr?: number;
};

type Stroke = {
  /** Stroke amplitude, px. */
  D: number;
  /** Onset, s. */
  t0: number;
  /** ln of the stroke's characteristic time. */
  mu: number;
  /** log-time dispersion. */
  sigma: number;
  /** Start and end direction of the stroke's circular arc, radians. */
  thetaStart: number;
  thetaEnd: number;
};

/** Abramowitz & Stegun 7.1.26. Max error 1.5e-7, plenty for a fixture. */
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-ax * ax);
  return sign * y;
}

/** Lognormal speed profile of one stroke, px/s, with `t` in seconds. */
function lognormalSpeed(t: number, s: Stroke): number {
  const dt = t - s.t0;
  if (dt <= 1e-6) return 0;
  const z = (Math.log(dt) - s.mu) / s.sigma;
  return (s.D / (s.sigma * Math.sqrt(2 * Math.PI) * dt)) * Math.exp(-0.5 * z * z);
}

/** Fraction of the stroke completed at `t` — the lognormal CDF. */
function lognormalPhase(t: number, s: Stroke): number {
  const dt = t - s.t0;
  if (dt <= 1e-6) return 0;
  return 0.5 * (1 + erf((Math.log(dt) - s.mu) / (s.sigma * Math.SQRT2)));
}

function drawStrokes(rng: Rng, chordAngle: number, chordLen: number): Stroke[] {
  const n = rng.bool(0.55) ? 2 : rng.bool(0.6) ? 3 : 1;
  const strokes: Stroke[] = [];

  // Primary ballistic stroke: carries most of the distance.
  const primaryShare = rng.normal({ mu: 0.9, sigma: 0.06 }, 0.7, 1.05);
  const muPrimary = Math.log(rng.normal({ mu: 0.42, sigma: 0.06 }, 0.22, 0.7));
  const bow = rng.gaussian(0, 0.19) * (rng.bool() ? 1 : -1);
  strokes.push({
    D: chordLen * primaryShare,
    t0: 0,
    mu: muPrimary,
    sigma: rng.uniform(0.18, 0.28),
    thetaStart: chordAngle + bow,
    thetaEnd: chordAngle - bow * rng.uniform(0.3, 0.9),
  });

  // Corrective strokes: short, late, and aimed roughly back at the target.
  let remaining = chordLen * (1 - primaryShare);
  for (let i = 1; i < n; i++) {
    const share = i === n - 1 ? 1 : rng.uniform(0.4, 0.8);
    const D = Math.max(2, Math.abs(remaining) * share + rng.gaussian(0, 3));
    remaining -= D;
    const onset = Math.exp(muPrimary) * rng.uniform(0.85, 1.35) + (i - 1) * rng.uniform(0.04, 0.09);
    strokes.push({
      D,
      t0: onset,
      mu: Math.log(rng.normal({ mu: 0.15, sigma: 0.03 }, 0.07, 0.3)),
      sigma: rng.uniform(0.18, 0.3),
      thetaStart: chordAngle + rng.gaussian(0, 0.35),
      thetaEnd: chordAngle + rng.gaussian(0, 0.35),
    });
  }
  return strokes;
}

/**
 * One synthetic "human" drag.
 *
 * The continuous trajectory is integrated on a 1 ms grid, then sampled at
 * irregular instants the way a real pointer stack delivers events, then given
 * narrowband tremor and (optionally) integer quantisation.
 */
export function synthesizeHumanTrace(seed: string, opts: SyntheticHumanOptions = {}): RawTrace {
  const rng = new Rng(seed);
  const chordRange = opts.chordPx ?? [180, 340];
  const angleRange = opts.angleRad ?? [-0.12, 0.12];
  const quantize = opts.quantizeToIntegers !== false;
  const viewport = opts.viewport ?? { w: 1512, h: 982 };

  const chordLen = rng.uniform(chordRange[0], chordRange[1]);
  const chordAngle = rng.uniform(angleRange[0], angleRange[1]);
  const start = opts.start ?? { x: rng.uniform(180, 320), y: rng.uniform(380, 560) };

  const strokes = drawStrokes(rng, chordAngle, chordLen);

  // Integrate to the point where every stroke has effectively finished, then
  // truncate at release (below). A lognormal decays asymptotically, so without
  // a release rule the hand crawls towards the target for hundreds of extra
  // milliseconds and the trace becomes mostly sub-100 px/s creep, which is not
  // what a recorded drag looks like.
  const tEnd = Math.max(...strokes.map((s) => s.t0 + Math.exp(s.mu + 3.2 * s.sigma)), 0.25);
  const dt = 0.001;
  const nFull = Math.ceil(tEnd / dt) + 1;

  const gx = new Float64Array(nFull);
  const gy = new Float64Array(nFull);
  const gv = new Float64Array(nFull);
  gx[0] = start.x;
  gy[0] = start.y;
  for (let i = 1; i < nFull; i++) {
    const t = i * dt;
    let vx = 0;
    let vy = 0;
    for (const s of strokes) {
      const sp = lognormalSpeed(t, s);
      if (sp <= 0) continue;
      const phase = lognormalPhase(t, s);
      const th = s.thetaStart + (s.thetaEnd - s.thetaStart) * phase;
      vx += sp * Math.cos(th);
      vy += sp * Math.sin(th);
    }
    gx[i] = gx[i - 1] + vx * dt;
    gy[i] = gy[i - 1] + vy * dt;
    gv[i] = Math.hypot(vx, vy);
  }

  // Release: the user lets go once the handle has essentially stopped moving,
  // rather than waiting for the lognormal's asymptotic settle. Everything after
  // the last instant above RELEASE_SPEED is crawl that a real recording would
  // never contain.
  const RELEASE_SPEED = 30; // px/s
  let n = nFull;
  for (let i = nFull - 1; i > 1; i--) {
    if (gv[i] > RELEASE_SPEED) {
      n = Math.min(nFull, i + 2);
      break;
    }
  }

  // A mid-gesture hesitation, occasionally: hold position for a while.
  let holdStart = -1;
  let holdMs = 0;
  if (rng.bool(0.35)) {
    holdStart = Math.floor(n * rng.uniform(0.45, 0.8));
    holdMs = rng.uniform(60, 190);
  }

  // Narrowband physiological tremor plus a little broadband sensor noise.
  const fx = rng.normal({ mu: 9.4, sigma: 2.4 }, 4, 16);
  const fy = rng.normal({ mu: 9.4, sigma: 2.4 }, 4, 16);
  const tremorAmp = rng.normal({ mu: 0.34, sigma: 0.09 }, 0.1, 0.7);
  const phx = rng.uniform(0, 2 * Math.PI);
  const phy = rng.uniform(0, 2 * Math.PI);

  const samples: Sample[] = [];
  let emitted = { x: 0, y: 0 };
  let target = { x: 0, y: 0 };
  let carry = { x: 0, y: 0 };
  let first = true;

  /**
   * @param speedPxS modelled speed at this instant. Tremor is scaled by it:
   *   a hand resting on a mouse does not drive the sensor, so a stationary
   *   pointer must be exactly stationary. Without this the 9 Hz tremor alone
   *   reads as ~20 px/s, every dwell sample counts as "active", and the fitted
   *   duration and velocity median are nonsense.
   */
  const push = (tMs: number, xRaw: number, yRaw: number, speedPxS: number): void => {
    const tSec = tMs / 1000;
    // Broadband sensor noise is gated by speed for the same reason tremor is.
    // Ungated, a 0.07 px jitter on a nearly-static target makes the quantiser's
    // carry random-walk across the rounding threshold, and the "stationary"
    // pointer emits a train of +/-1 px hops at 125 px/s apiece. Real optical
    // sensors have a deadband; a hand at rest produces no events at all.
    const gate = Math.min(1, speedPxS / 80);
    let x = xRaw + gate * (tremorAmp * Math.sin(2 * Math.PI * fx * tSec + phx) + rng.gaussian(0, 0.07));
    let y = yRaw + gate * (tremorAmp * Math.sin(2 * Math.PI * fy * tSec + phy) + rng.gaussian(0, 0.07));
    const ideal = { x, y };
    if (quantize) {
      if (first) {
        x = Math.round(x);
        y = Math.round(y);
      } else {
        // Delta quantisation with residual carry; see the note in
        // src/core/emit.ts on why the delta is measured against the previous
        // *ideal* position rather than the previous emitted one.
        const rx = x - target.x + carry.x;
        const ry = y - target.y + carry.y;
        const dx = Math.round(rx);
        const dy = Math.round(ry);
        carry = { x: rx - dx, y: ry - dy };
        x = emitted.x + dx;
        y = emitted.y + dy;
      }
    }
    target = ideal;
    // A browser fires pointermove when the pointer *moves*. Suppressing
    // no-op samples is what turns a dwell into a gap in the event stream,
    // which is how a real capture records one.
    const moved = first || x !== emitted.x || y !== emitted.y;
    emitted = { x, y };
    first = false;
    if (moved) samples.push({ x, y, t: tMs });
  };

  // The trajectory is indexed by its own clock `gt`, which stands still during a
  // hesitation while wall-clock time keeps running. Interpolating at the exact
  // instant (rather than snapping to the nearest ms) keeps the emitted velocity
  // equal to the modelled velocity instead of adding rounding noise to it.
  const at = (gtMs: number): { x: number; y: number; v: number } => {
    const c = Math.min(Math.max(gtMs, 0), n - 1);
    const i0 = Math.floor(c);
    const i1 = Math.min(i0 + 1, n - 1);
    const f = c - i0;
    return {
      x: gx[i0] + (gx[i1] - gx[i0]) * f,
      y: gy[i0] + (gy[i1] - gy[i0]) * f,
      v: gv[i0] + (gv[i1] - gv[i0]) * f,
    };
  };

  // Pre-gesture dwell: the hand is on the handle before it starts moving. It
  // emits nothing (a still pointer fires no events) but it does consume time,
  // so `t = 0` is the pointerdown, not the first movement.
  const preMs = rng.uniform(40, 160);
  push(0, gx[0], gy[0], 0);

  let tMs = preMs;
  let gt = 0;
  let injectedHold = false;
  while (gt < n - 1) {
    let step = rng.normal({ mu: 8.0, sigma: 2.0 }, 3.5, 20);
    if (rng.bool(0.04)) step += rng.uniform(8, 22); // dropped frame

    if (holdStart >= 0 && !injectedHold && gt >= holdStart) {
      const held = at(gt);
      const holdEnd = tMs + holdMs;
      while (tMs < holdEnd) {
        push(tMs, held.x, held.y, 0);
        tMs += rng.normal({ mu: 8.0, sigma: 2.0 }, 3.5, 20);
      }
      injectedHold = true;
    }

    const p = at(gt);
    push(tMs, p.x, p.y, p.v);
    tMs += step;
    gt += step;
  }

  // Post-gesture dwell before the button comes up: likewise silent, but the
  // final sample is stamped at the end of it so the trace's span is honest.
  const postMs = rng.uniform(30, 140);
  samples.push({ x: emitted.x, y: emitted.y, t: tMs + postMs });

  return {
    samples,
    meta: {
      device_hint: opts.device ?? (quantize ? 'mouse' : 'trackpad'),
      viewport,
      dpr: opts.dpr ?? 2,
      coalesced_events_used: true,
      pointer_type: 'mouse',
      gesture: 'drag',
    },
  };
}

/** A batch of independent traces, one Rng per trace, all derived from `seedPrefix`. */
export function synthesizeHumanTraces(
  count: number,
  seedPrefix: string,
  opts: SyntheticHumanOptions = {},
): RawTrace[] {
  const out: RawTrace[] = [];
  for (let i = 0; i < count; i++) {
    // FNV-1a of the label so each trace gets an independent stream.
    let h = 0x811c9dc5;
    const label = `${seedPrefix}/${i}`;
    for (let c = 0; c < label.length; c++) {
      h ^= label.charCodeAt(c);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    const a = h >>> 0;
    const b = Math.imul(h ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
    const c2 = Math.imul(b ^ (i + 1), 0xc2b2ae35) >>> 0;
    const d = Math.imul(c2 ^ 0x27d4eb2f, 0x165667b1) >>> 0;
    const seed = [a, b, c2, d].map((u) => u.toString(16).padStart(8, '0')).join('');
    out.push(synthesizeHumanTrace(seed, opts));
  }
  return out;
}
