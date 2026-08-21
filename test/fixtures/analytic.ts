/**
 * Closed-form trajectories with known kinematics, used to calibrate the ruler
 * (PIE §4.3). Nothing here may import the generator: the point is to test the
 * analyser against mathematics, not against another piece of PIE.
 */

import { minJerkDisplacement } from '../../src/core/minjerk.js';
import type { Sample } from '../../src/types.js';

export type Vec = { x: number; y: number };

/**
 * A straight minimum-jerk reach from `from` to `to` over `durationMs`.
 * Closed form: `v_peak = 1.875 * D / T` at `t = T/2`.
 */
export function minJerkSamples(args: {
  from: Vec;
  to: Vec;
  durationMs: number;
  dtMs: number;
}): Sample[] {
  const { from, to, durationMs, dtMs } = args;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const D = Math.hypot(dx, dy);
  const ux = dx / D;
  const uy = dy / D;
  const out: Sample[] = [];
  for (let t = 0; t <= durationMs + 1e-9; t += dtMs) {
    const s = minJerkDisplacement(t, { amplitude_px: D, onset_ms: 0, duration_ms: durationMs });
    out.push({ x: from.x + ux * s, y: from.y + uy * s, t });
  }
  return out;
}

/** Straight line traversed at exactly `speedPxS`. */
export function constantVelocitySamples(args: {
  from: Vec;
  to: Vec;
  speedPxS: number;
  dtMs: number;
}): Sample[] {
  const { from, to, speedPxS, dtMs } = args;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const D = Math.hypot(dx, dy);
  const T = (D / speedPxS) * 1000;
  const ux = dx / D;
  const uy = dy / D;
  const out: Sample[] = [];
  for (let t = 0; t <= T + 1e-9; t += dtMs) {
    const s = (speedPxS * t) / 1000;
    out.push({ x: from.x + ux * s, y: from.y + uy * s, t });
  }
  return out;
}

/** Circular arc of radius R at constant speed. Curvature is exactly 1/R. */
export function arcSamples(args: {
  centre: Vec;
  radius: number;
  thetaStart: number;
  thetaEnd: number;
  speedPxS: number;
  dtMs: number;
}): Sample[] {
  const { centre, radius, thetaStart, thetaEnd, speedPxS, dtMs } = args;
  const arcLen = Math.abs(thetaEnd - thetaStart) * radius;
  const T = (arcLen / speedPxS) * 1000;
  const out: Sample[] = [];
  for (let t = 0; t <= T + 1e-9; t += dtMs) {
    const f = t / T;
    const th = thetaStart + (thetaEnd - thetaStart) * f;
    out.push({ x: centre.x + radius * Math.cos(th), y: centre.y + radius * Math.sin(th), t });
  }
  return out;
}
