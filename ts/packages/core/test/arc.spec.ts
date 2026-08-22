/**
 * The curvature-constrained path (spec 03 §4.2).
 *
 * Two things have to hold, and the second matters as much as the first:
 *
 *   1. With waypoints, the pointer follows them — it stays on the dial instead
 *      of cutting the chord.
 *   2. WITHOUT waypoints, nothing changed. Every Experiment 01 number was
 *      measured on the two-endpoint path, and a "harmless" refactor of it would
 *      silently invalidate the calibrated theta committed on disk.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { generate, generateManifest } from '../src/engine/generate.js';
import { PolyBezierLut } from '../src/engine/geometry.js';
import { seedFrom } from '../src/engine/prng.js';
import type { CalibratedProfile, Point } from '../src/types.js';

const PROFILE: CalibratedProfile = JSON.parse(
  readFileSync('../data/profiles/ref-synthetic-0001.calibrated.json', 'utf8'),
);

const CENTRE = { x: 400, y: 400 };
const RADIUS = 110;

function onCircle(angle: number): Point {
  return { x: CENTRE.x + RADIUS * Math.cos(angle), y: CENTRE.y + RADIUS * Math.sin(angle) };
}

/** Interior waypoints along the arc, as the adapter and the MCP tool supply them. */
function arc(from: number, to: number, n = 8): Point[] {
  return Array.from({ length: n - 1 }, (_, i) => onCircle(from + ((to - from) * (i + 1)) / n));
}

/** Mean |distance from the dial centre − radius|, as a fraction of the radius. */
function radialDeviation(samples: readonly Point[]): number {
  const total = samples.reduce(
    (a, s) => a + Math.abs(Math.hypot(s.x - CENTRE.x, s.y - CENTRE.y) - RADIUS),
    0,
  );
  return total / samples.length / RADIUS;
}

describe('constrained path', () => {
  it('leaves the two-endpoint path byte-identical when no waypoints are given', () => {
    const a = { x: 100, y: 200 };
    const b = { x: 520, y: 260 };
    const plain = generateManifest(PROFILE, a, b, seedFrom('arc-regression', 1));
    const emptyVia = generateManifest(PROFILE, a, b, seedFrom('arc-regression', 1), { via: [] });

    // Not "close": identical. The branch must be inert, or Experiment 01's
    // committed calibration describes a generator that no longer exists.
    expect(emptyVia.samples).toEqual(plain.samples);
  });

  it('cuts the chord without waypoints — which is the tell rotate-1 catches', () => {
    const from = -Math.PI / 2;
    const to = from - 1.7;
    const m = generateManifest(PROFILE, onCircle(from), onCircle(to), seedFrom('arc-chord', 2));
    // A Bezier between two points on a circle passes well inside it.
    expect(radialDeviation(m.samples)).toBeGreaterThan(0.12);
  });

  it('follows the arc when the waypoints are supplied', () => {
    const from = -Math.PI / 2;
    const to = from - 1.7;
    for (let i = 0; i < 12; i++) {
      const m = generateManifest(PROFILE, onCircle(from), onCircle(to), seedFrom('arc-follow', i), {
        via: arc(from, to),
      });
      // Comfortably inside the 0.06 band `rotate-1` treats as "on the dial",
      // across seeds rather than for one lucky draw.
      expect(radialDeviation(m.samples)).toBeLessThan(0.05);
    }
  });

  it('still lands on the endpoints it was given', () => {
    const from = -Math.PI / 2;
    const to = from + 2.2;
    const start = onCircle(from);
    const end = onCircle(to);
    const m = generateManifest(PROFILE, start, end, seedFrom('arc-ends', 3), {
      via: arc(from, to),
    });
    const last = m.samples[m.samples.length - 1];
    // Drift is anchored and the terminal overshoot is pulled back, exactly as on
    // a straight reach: a rotation that ends 20 px off the knob is a mis-aim,
    // not realism.
    expect(Math.hypot(m.samples[0].x - start.x, m.samples[0].y - start.y)).toBeLessThan(6);
    expect(Math.hypot(last.x - end.x, last.y - end.y)).toBeLessThan(6);
  });

  it('keeps the velocity profile non-constant along the arc', () => {
    const from = 0;
    const to = 2.0;
    const { manifest } = generate(PROFILE, onCircle(from), onCircle(to), seedFrom('arc-v', 4), {
      via: arc(from, to),
    });
    const speeds: number[] = [];
    for (let i = 1; i < manifest.samples.length; i++) {
      const dt = Math.max(1e-3, (manifest.samples[i].t - manifest.samples[i - 1].t) / 1000);
      speeds.push(
        Math.hypot(
          manifest.samples[i].x - manifest.samples[i - 1].x,
          manifest.samples[i].y - manifest.samples[i - 1].y,
        ) / dt,
      );
    }
    const mean = speeds.reduce((a, b) => a + b, 0) / speeds.length;
    const peak = Math.max(...speeds);
    // The timing stage must still be doing its job on a constrained path: a
    // constant-speed sweep is the negative control, not the measurement.
    expect(peak / mean).toBeGreaterThan(1.4);
  });

  it('passes through every waypoint it was given', () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 50, y: 80 },
      { x: 140, y: 60 },
      { x: 200, y: 0 },
    ];
    const lut = new PolyBezierLut(pts);
    for (const p of pts) {
      // Sample the whole path and check something lands on each waypoint.
      let best = Infinity;
      for (let s = 0; s <= lut.length; s += lut.length / 400) {
        const q = lut.pointAt(s);
        best = Math.min(best, Math.hypot(q.x - p.x, q.y - p.y));
      }
      expect(best).toBeLessThan(1);
    }
  });
});
