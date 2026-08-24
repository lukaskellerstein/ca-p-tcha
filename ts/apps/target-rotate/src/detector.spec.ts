/**
 * The rotation detector's own tests.
 *
 * `radial_deviation` is the one to watch: it is the assertion behind the
 * curvature-constrained path (spec 03 §4.2), and it was written before that
 * geometry existed. A chord-cutting turn must be caught by it, or the engine
 * work it justifies cannot be said to have been verified by anything.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type AngleSample, evaluate, extractFeatures } from './detector.js';

/**
 * The cut this family is actually judged at (spec 04 §3.4).
 *
 * Read from the committed operating point, not from a constant in the source:
 * since spec 04 §4 the page reaches no verdict of its own, and a test pinning
 * the negative control against a different number from the one the server
 * applies is not testing the detector that runs.
 */
const CUT = (() => {
  const op = JSON.parse(
    readFileSync(
      resolve(import.meta.dirname, '../../../../data/operating-points/rotate.rotate-1.json'),
      'utf8',
    ),
  );
  const c = op.rungs?.standard?.cut_at_fpr?.[op.primary_fpr.toFixed(2)];
  if (typeof c !== 'number') {
    throw new Error('rotate has no calibrated cut — run `npm run calibrate:detectors`');
  }
  return c;
})();

const R = 100;

/** A hand on a knob: stays on the arc, varies its speed, overshoots and returns. */
function onArc(sweep = -1.6): AngleSample[] {
  const out: AngleSample[] = [];
  const n = 60;
  const overshoot = sweep * 1.08;
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    const s = 10 * f ** 3 - 15 * f ** 4 + 6 * f ** 5;
    out.push({
      angle: -Math.PI / 2 + overshoot * s,
      // A finger wanders a couple of px off the ring; it does not cross the dial.
      radius: R + Math.sin(i / 4) * 2.5,
      t: i * 8,
    });
  }
  // Back off the overshoot.
  for (let i = 1; i <= 10; i++) {
    out.push({
      angle: -Math.PI / 2 + overshoot - (overshoot - sweep) * (i / 10),
      radius: R + Math.sin(i / 3) * 2,
      t: (n + i) * 8,
    });
  }
  return out;
}

/** A chord: straight from the knob's start to its end, across the middle. */
function acrossTheChord(sweep = -1.6): AngleSample[] {
  const from = -Math.PI / 2;
  const to = from + sweep;
  const a = { x: R * Math.cos(from), y: R * Math.sin(from) };
  const b = { x: R * Math.cos(to), y: R * Math.sin(to) };
  const out: AngleSample[] = [];
  const n = 30;
  let unwrapped = from;
  let prevRaw = from;
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    const x = a.x + (b.x - a.x) * f;
    const y = a.y + (b.y - a.y) * f;
    const raw = Math.atan2(y, x);
    let d = raw - prevRaw;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    unwrapped += d;
    prevRaw = raw;
    out.push({ angle: unwrapped, radius: Math.hypot(x, y), t: i * 16 });
  }
  return out;
}

describe('rotate detector', () => {
  it('flags a turn delivered as a chord across the dial — the negative control', () => {
    const f = extractFeatures(acrossTheChord(), R, 0.5, 3);
    const state = evaluate(f, true);

    // The pointer has to leave the ring to cut the chord; that is the whole tell.
    expect(f?.radial_deviation).toBeGreaterThan(0.12);
    // The page reaches no verdict since spec 04 §4 — the score against the
    // calibrated cut is what the detector actually produces.
    expect(state.score ?? 0).toBeGreaterThanOrEqual(CUT);
    expect(state.score).toBeGreaterThanOrEqual(CUT);

    const fired = state.rules.filter((r) => r.penalty > 0.5).map((r) => r.name);
    expect(fired).toContain('radial_deviation');
    expect(fired).toContain('monotonicity');
  });

  it('accepts a turn that followed the arc, overshot and came back', () => {
    const f = extractFeatures(onArc(), R, -1.2, 180);
    const state = evaluate(f, true);

    expect(f?.radial_deviation).toBeLessThan(0.06);
    expect(f?.angular_reversals).toBeGreaterThanOrEqual(1);
    expect(state.score).toBeLessThan(CUT);
    expect(state.solved).toBe(true);
  });

  it('unwraps the angle rather than reading the atan2 cut as a reversal', () => {
    // A turn through the -π/π boundary is one continuous motion; a detector that
    // read raw atan2 would see a 2π jump and report both a reversal and an
    // impossible angular velocity.
    const f = extractFeatures(acrossTheChord(-3.0), R, 0, 3);
    expect(f?.angular_reversals).toBeLessThan(3);
  });

  it('scores nothing from a turn too short to describe', () => {
    expect(extractFeatures([{ angle: 0, radius: R, t: 0 }], R, 0, 0)).toBeNull();
    expect(evaluate(null, true).verdict).toBe('undetermined');
  });
});
