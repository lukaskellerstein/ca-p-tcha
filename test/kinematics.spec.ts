/**
 * Definition of Done — Phase 1 (PIE §4.3).
 *
 * These calibrate the ruler against closed-form trajectories. Until they pass,
 * every downstream measurement is wrong in a way that looks plausible.
 */

import { describe, expect, it } from 'vitest';
import { analyze, V_MIN } from '../src/kinematics/features.js';
import { Rng } from '../src/core/prng.js';
import { arcSamples, constantVelocitySamples, minJerkSamples } from './fixtures/analytic.js';
import type { Sample } from '../src/types.js';

/** Peak speed and its time, read straight off the analysed arrays. */
function peak(samples: Sample[]): { v: number; t: number } {
  const k = analyze(samples);
  let best = { v: -Infinity, t: 0 };
  for (let i = 0; i < k.v.length; i++) {
    if (k.v[i] > best.v) best = { v: k.v[i], t: k.t[i] };
  }
  return best;
}

const D = 420; // px
const T = 700; // ms
const V_PEAK_CLOSED_FORM = (1.875 * D) / (T / 1000); // px/s

describe('Phase 1 — kinematic analyser', () => {
  it('recovers v_peak within 2% and t_peak within 3% of T/2 on a min-jerk reach', () => {
    const samples = minJerkSamples({
      from: { x: 100, y: 300 },
      to: { x: 100 + D * Math.cos(0.6), y: 300 + D * Math.sin(0.6) },
      durationMs: T,
      dtMs: 4,
    });
    const p = peak(samples);

    // This is the filter's own attenuation bias. Without pinning it here you
    // cannot later tell analyser error from generator error.
    const relErr = Math.abs(p.v - V_PEAK_CLOSED_FORM) / V_PEAK_CLOSED_FORM;
    expect(relErr).toBeLessThan(0.02);

    expect(Math.abs(p.t - T / 2)).toBeLessThan(0.03 * (T / 2));
  });

  it('reports |a| < 1 px/s^2 in the interior for constant-velocity input', () => {
    const samples = constantVelocitySamples({
      from: { x: 40, y: 40 },
      to: { x: 640, y: 340 },
      speedPxS: 500,
      dtMs: 5,
    });
    const k = analyze(samples);
    // The interior excludes one SG half-window (9 samples) at each end, where
    // the filter is evaluating its polynomial off-centre.
    const pad = 9;
    for (let i = pad; i < k.a.length - pad; i++) {
      expect(Math.abs(k.a[i])).toBeLessThan(1);
    }
  });

  it('reports curvature < 1e-6 everywhere on a straight line', () => {
    const samples = constantVelocitySamples({
      from: { x: 0, y: 0 },
      to: { x: 800, y: 200 },
      speedPxS: 600,
      dtMs: 5,
    });
    const k = analyze(samples);
    let checked = 0;
    for (let i = 0; i < k.curvature.length; i++) {
      if (Number.isNaN(k.curvature[i])) continue;
      checked++;
      expect(k.curvature[i]).toBeLessThan(1e-6);
    }
    expect(checked).toBeGreaterThan(10);
  });

  it('recovers curvature = 1/R within 2% on a circular arc', () => {
    for (const R of [80, 200, 500]) {
      const samples = arcSamples({
        centre: { x: 600, y: 400 },
        radius: R,
        thetaStart: 0,
        thetaEnd: Math.PI / 2,
        speedPxS: 400,
        dtMs: 4,
      });
      const k = analyze(samples);
      const interior: number[] = [];
      const pad = 9;
      for (let i = pad; i < k.curvature.length - pad; i++) {
        if (!Number.isNaN(k.curvature[i])) interior.push(k.curvature[i]);
      }
      const mean = interior.reduce((a, b) => a + b, 0) / interior.length;
      expect(Math.abs(mean - 1 / R) / (1 / R)).toBeLessThan(0.02);
    }
  });

  it('recovers v_peak within 5% under N(0, 0.5 px) per-sample noise', () => {
    const clean = minJerkSamples({
      from: { x: 100, y: 300 },
      to: { x: 100 + D, y: 300 + 60 },
      durationMs: T,
      dtMs: 4,
    });
    const base = peak(clean).v;

    // Averaged over several noise realisations so the assertion is about the
    // estimator, not about one lucky draw.
    for (let trial = 0; trial < 8; trial++) {
      const rng = new Rng(`00000000000000000000000000000${(trial + 10).toString(16)}`);
      const noisy = clean.map((s) => ({
        x: s.x + rng.gaussian(0, 0.5),
        y: s.y + rng.gaussian(0, 0.5),
        t: s.t,
      }));
      const got = peak(noisy).v;
      expect(Math.abs(got - base) / base).toBeLessThan(0.05);
    }
  });

  it('recovers v_peak within 5% after dropping 30% of samples', () => {
    const clean = minJerkSamples({
      from: { x: 100, y: 300 },
      to: { x: 100 + D, y: 300 + 60 },
      durationMs: T,
      dtMs: 4,
    });
    const base = peak(clean).v;

    for (let trial = 0; trial < 8; trial++) {
      const rng = new Rng(`0000000000000000000000000000ab${(trial + 16).toString(16)}`);
      const kept = clean.filter((_, i) => i === 0 || i === clean.length - 1 || rng.nextFloat() > 0.3);
      expect(kept.length).toBeLessThan(clean.length * 0.8);
      const got = peak(kept).v;
      expect(Math.abs(got - base) / base).toBeLessThan(0.05);
    }
  });

  it('marks curvature null (NaN) wherever speed is at or below V_MIN', () => {
    const samples = minJerkSamples({
      from: { x: 0, y: 0 },
      to: { x: 300, y: 0 },
      durationMs: 600,
      dtMs: 5,
    });
    // A 200 ms dwell before the reach: v ~ 0 there.
    const dwell: Sample[] = [];
    for (let t = 0; t < 200; t += 5) dwell.push({ x: 0, y: 0, t });
    const k = analyze([...dwell, ...samples.map((s) => ({ ...s, t: s.t + 200 }))]);

    // Curvature is gated twice: v > V_MIN (the spec's gate) and the path must
    // advance far enough within the smoothing window to have a direction. The
    // first gate is necessary, so every slow sample must be undefined; the
    // second may additionally reject samples that pass the first.
    let defined = 0;
    for (let i = 0; i < k.v.length; i++) {
      if (k.v[i] <= V_MIN) expect(Number.isNaN(k.curvature[i])).toBe(true);
      if (!Number.isNaN(k.curvature[i])) {
        defined++;
        expect(k.v[i]).toBeGreaterThan(V_MIN);
      }
    }
    // A clean 300 px reach is resolvable over most of its length.
    expect(defined).toBeGreaterThan(20);
    expect(k.scalars.active_fraction).toBeGreaterThan(0.3);
    expect(k.scalars.active_fraction).toBeLessThan(0.95);
  });

  it('measures duration and path efficiency over the moving window only', () => {
    const samples = minJerkSamples({
      from: { x: 0, y: 0 },
      to: { x: 400, y: 0 },
      durationMs: 500,
      dtMs: 5,
    });
    const dwell: Sample[] = [];
    for (let t = 0; t < 300; t += 5) dwell.push({ x: 0, y: 0, t });
    const k = analyze([...dwell, ...samples.map((s) => ({ ...s, t: s.t + 300 }))]);

    // A 300 ms pre-roll must not be counted in the gesture's duration.
    expect(k.scalars.duration_ms).toBeGreaterThan(300);
    expect(k.scalars.duration_ms).toBeLessThan(560);
    expect(k.scalars.path_efficiency).toBeGreaterThan(0.99);
    expect(k.scalars.path_length_px).toBeGreaterThan(395);
    expect(k.scalars.path_length_px).toBeLessThan(405);
  });

  it('counts a single min-jerk reach as exactly one submovement', () => {
    const samples = minJerkSamples({
      from: { x: 0, y: 0 },
      to: { x: 350, y: 120 },
      durationMs: 650,
      dtMs: 4,
    });
    const k = analyze(samples);
    expect(k.submovements.length).toBe(1);
    expect(k.submovements[0].amplitude_px).toBeGreaterThan(340);
  });

  it('separates two staggered reaches into two submovements', () => {
    const a = minJerkSamples({
      from: { x: 0, y: 0 },
      to: { x: 300, y: 0 },
      durationMs: 400,
      dtMs: 4,
    });
    const b = minJerkSamples({
      from: { x: 300, y: 0 },
      to: { x: 340, y: 20 },
      durationMs: 200,
      dtMs: 4,
    }).map((s) => ({ ...s, t: s.t + 500 }));
    const k = analyze([...a, ...b]);
    expect(k.submovements.length).toBe(2);
    expect(k.scalars.primary_amplitude_frac).toBeGreaterThan(0.7);
    expect(k.scalars.corrective_onset_frac).not.toBeNull();
  });
});
