/**
 * Stage C — Emission, and Stage D — Sensor model (PIE §6.4, §6.5).
 *
 * Everything that perturbs the *path* has already happened by the time we get
 * here (Stages A and B). What remains is how the device reports it: at
 * irregular instants, with tremor, through a quantiser.
 */

import type { Dist, DistMinMax, Point, QuantizationMode, Sample } from '../types.js';
import type { Rng } from './prng.js';
import type { SProfile } from './timing.js';

export type TremorMode = 'white' | 'narrowband';

export type EmitOptions = {
  sProfile: SProfile;
  /** Arc length -> world point, drift already applied. */
  pointAt: (s: number) => Point;
  intervals: DistMinMax;
  tremorSigmaPx: number;
  tremorMode: TremorMode;
  /** Required when tremorMode is 'narrowband'. */
  tremorHz?: Dist;
  quantization: QuantizationMode;
};

export function emitSamples(rng: Rng, opts: EmitOptions): Sample[] {
  const times = drawInstants(rng, opts.sProfile.total_ms, opts.intervals);

  // Narrowband tremor is one oscillator per axis for the whole gesture, so its
  // phase is coherent across samples; white tremor is redrawn per sample.
  const fx = opts.tremorHz ? clamp(rng.normal(opts.tremorHz), 1, 30) : 0;
  const fy = opts.tremorHz ? clamp(rng.normal(opts.tremorHz), 1, 30) : 0;
  const phx = rng.uniform(0, 2 * Math.PI);
  const phy = rng.uniform(0, 2 * Math.PI);
  // RMS of A*sin() is A/sqrt(2); match the fitted sigma.
  const amp = opts.tremorSigmaPx * Math.SQRT2;

  const out: Sample[] = [];
  let carryX = 0;
  let carryY = 0;
  /** Last emitted (post-quantisation) position. */
  let prev: Point | null = null;
  /** Last ideal (pre-quantisation) position, for the delta the quantiser rounds. */
  let targetPrev: Point | null = null;

  for (const t of times) {
    const p = opts.pointAt(opts.sProfile.at(t));

    let x = p.x;
    let y = p.y;
    if (opts.tremorSigmaPx > 0) {
      if (opts.tremorMode === 'narrowband') {
        const ts = t / 1000;
        x += amp * Math.sin(2 * Math.PI * fx * ts + phx);
        y += amp * Math.sin(2 * Math.PI * fy * ts + phy);
      } else {
        x += rng.gaussian(0, opts.tremorSigmaPx);
        y += rng.gaussian(0, opts.tremorSigmaPx);
      }
    }

    // The quantiser's input is the position the sensor is actually presented
    // with — path plus tremor — so the ideal delta is measured against that,
    // not against the noise-free path.
    const ideal: Point = { x, y };

    if (opts.quantization === 'integer_delta') {
      if (prev === null) {
        x = Math.round(x);
        y = Math.round(y);
      } else {
        // Round the delta BETWEEN CONSECUTIVE SAMPLES and carry the residual
        // forward, so a 0.3 px/sample drift emits one step every third sample
        // instead of rounding to zero forever.
        //
        // Note this quantises `target_i - target_{i-1}`, not
        // `target_i - emitted_{i-1} + carry` as §6.5 writes it. That form is a
        // double integrator: `emitted_prev` already lags the target by the
        // rounding residual, so adding `carry` on top counts it twice. Feed it
        // a stationary target and it does not settle — it limit-cycles, +1, -1,
        // +1, forever, and a pointer that is not moving emits a 125 px/s dither
        // train. Carrying the residual of the *delta* preserves the sub-pixel
        // intent the spec is after and is stable at rest.
        const wantX = x - targetPrev!.x + carryX;
        const wantY = y - targetPrev!.y + carryY;
        const dx = Math.round(wantX);
        const dy = Math.round(wantY);
        carryX = wantX - dx;
        carryY = wantY - dy;
        x = prev.x + dx;
        y = prev.y + dy;
      }

      // A pointer that has not moved fires no event. Suppressing no-ops is what
      // gives the emitted stream the quantisation-limited interval tail that a
      // real slow-moving mouse has, and it is why the fitter reads the polling
      // cadence robustly rather than from the mean.
      if (prev !== null && x === prev.x && y === prev.y) {
        targetPrev = ideal;
        continue;
      }
    }

    prev = { x, y };
    targetPrev = ideal;
    out.push({ x, y, t });
  }

  if (out.length < 2) {
    throw new Error('emitSamples: gesture collapsed to fewer than 2 samples');
  }

  // §6.4 post-condition. The driver dispatches these in order; a non-monotonic
  // t means it dispatches the gesture scrambled.
  const t0 = out[0].t;
  for (let i = 0; i < out.length; i++) {
    out[i] = { ...out[i], t: out[i].t - t0 };
    if (i > 0 && !(out[i].t > out[i - 1].t)) {
      throw new Error(`emitSamples: t is not strictly increasing at index ${i}`);
    }
  }
  return out;
}

/**
 * Sample instants, drawn FORWARD (§6.4).
 *
 * Never by perturbing a fixed grid after the fact: perturbing already-assigned
 * timestamps can reorder them, and the driver would then dispatch the gesture
 * out of order.
 */
export function drawInstants(rng: Rng, totalMs: number, intervals: DistMinMax): number[] {
  const lo = Math.max(0.5, intervals.min);
  const hi = Math.max(lo + 0.5, intervals.max);
  const ts: number[] = [0];
  let t = 0;
  let guard = 0;
  while (t < totalMs) {
    if (++guard > 1_000_000) throw new Error('drawInstants: runaway loop');
    const dt = clamp(rng.normal(intervals), lo, hi);
    t += dt;
    if (t >= totalMs) {
      // Land exactly on the end so the gesture finishes where it was aimed.
      if (totalMs - ts[ts.length - 1] > 0.5) ts.push(totalMs);
      break;
    }
    ts.push(t);
  }
  return ts;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
