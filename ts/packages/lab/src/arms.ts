/**
 * The delivery arms, and how each one shapes a gesture.
 *
 * Extracted from `control.ts` by spec 04 §3.2 for a structural reason rather
 * than a tidiness one: the calibration run needs the **stand-in** arm inside
 * `runTrials`, and `control.ts` already imports `runner.ts`. Putting the arm
 * definitions in either of those files makes the import graph a cycle. They
 * belong underneath both.
 *
 * Every arm travels the *same plan* through the *same driver* and differs only
 * in how the pointer gets from one coordinate to the next. That is the whole
 * design: anything else would confound the comparison with a different aim
 * point rather than a different motion.
 */

import { type Point, type Sample, synthesizeHumanTrace, syntheticTyping } from '@pie/core';
import { linearConstantVelocity } from './baselines.js';
import type { PIEDriver } from './driver.js';

/**
 * The four delivery arms. The first three match `py/tools.py` exactly.
 *
 * `pie` is the measurement. `robotic-line` is the negative control and the one
 * that must be flagged — a pipeline that cannot catch a straight line at
 * constant velocity says nothing reassuring when it fails to flag anything
 * else. `robotic-pw` bypasses the driver entirely. `stand-in` is new in spec
 * 04: it is the reference population, and it is never an arm under test.
 */
export const ARMS = ['pie', 'robotic-line', 'robotic-pw', 'stand-in'] as const;
export type Arm = (typeof ARMS)[number];

export function isArm(value: unknown): value is Arm {
  return typeof value === 'string' && (ARMS as readonly string[]).includes(value);
}

/**
 * The negative control: straight line, constant velocity, exact centres.
 *
 * It ignores the step's waypoints, and should: cutting the chord off a rotation
 * dial is precisely what an unsophisticated script does, and `radial_deviation`
 * is the feature that catches it (spec 03 §5.5).
 */
export function applyRoboticLine(driver: PIEDriver): void {
  driver.makeGesture = (from: Point, to: Point, seed: string) =>
    linearConstantVelocity(from, to, seed);
}

/**
 * The reference arm (spec 04 §3.2).
 *
 * Delivers through the sigma-lognormal stand-in of `@pie/core`'s
 * `capture/synthetic-human.ts` and the stand-in typist of `typing/synthetic.ts`
 * — **not** through the generative engine. That distinction is the entire
 * reason this arm exists: an operating point calibrated against a population
 * PIE generated would place the cut so as to accept exactly the thing being
 * measured, and the resulting 0% flag rate would be arithmetic, not a finding.
 *
 * It is a stand-in, never a human. Every operating point derived from it, and
 * every figure derived from those, says `synthetic-fixture`.
 */
export function applyStandIn(driver: PIEDriver): void {
  driver.makeGesture = (from: Point, to: Point, seed: string, kind) => {
    const theta = Math.atan2(to.y - from.y, to.x - from.x);
    const chord = Math.hypot(to.x - from.x, to.y - from.y);
    const trace = synthesizeHumanTrace(seed, {
      start: from,
      chordPx: [chord, chord],
      angleRad: [theta, theta],
    });
    const samples = kind === 'drag' ? trace.samples : acquire(trace.samples, to);
    return { samples, seed, profile_id: 'stand-in', gesture: kind };
  };

  driver.makeTyping = (text: string, seed: string) => {
    const trace = syntheticTyping(text, seed);
    // `KeyEvent` carries absolute {down, up}; `TypedKey` carries {downMs, upMs}
    // relative to the manifest's own start. Rebase onto the first keypress.
    const t0 = trace.keys.length > 0 ? trace.keys[0].down : 0;
    const last = trace.keys[trace.keys.length - 1];
    return {
      keys: trace.keys.map((k) => ({ key: k.key, downMs: k.down - t0, upMs: k.up - t0 })),
      text,
      seed,
      profile_id: 'stand-in',
      total_ms: last ? last.up - t0 : 0,
    };
  };
}

/**
 * Land an *acquisition* on its target, without touching the path's shape.
 *
 * `synthesizeHumanTrace` was written to synthesise a free reach for the fitter,
 * not to hit a nominated point, so its terminus scatters — measured over 200
 * draws, median 18.4 px and p95 78.0 px, mostly vertical. As a *delivery* arm
 * that is not human-like, it is unaimed: a person moving to a visible handle
 * does not miss it by 78 px, they make corrective submovements until they are
 * on it. Left uncorrected it made the pointer-down miss the handle outright,
 * so no drag ever started and the page published no telemetry — measured at
 * 4/15 lost on `/slider` and 6/15 on `/puzzle`, and a reference population
 * missing its failed acquisitions is a *biased* one, which is worse than a
 * small one.
 *
 * The correction is a **rigid translation ramped in over the tail**, so every
 * shape and velocity feature the detectors read — bow, velocity_cv,
 * interval_cv, submovement structure — is preserved exactly, and only the
 * arrival point moves.
 *
 * It is applied to `move` and `click` and **never to `drag`**. A drag's
 * terminus is where the hand *releases*, and on `/puzzle` that release point
 * against a notch is precisely what `final_error_px` measures — the feature
 * whose finding is that a machine's landing error is suspiciously close to
 * zero. Correcting that would hand the reference population a machine's
 * precision and calibrate `/puzzle` against a robot (spec 04 §3.2).
 */
function acquire(samples: readonly Sample[], to: Point): Sample[] {
  if (samples.length === 0) return [...samples];
  const last = samples[samples.length - 1];
  const dx = to.x - last.x;
  const dy = to.y - last.y;
  if (dx === 0 && dy === 0) return [...samples];
  // Ramp over the final third, so the correction reads as a closing
  // submovement rather than a step discontinuity a jerk feature would catch.
  const tail = Math.max(1, Math.floor(samples.length / 3));
  const first = samples.length - tail;
  return samples.map((s, i) => {
    if (i < first) return { ...s };
    const w = (i - first + 1) / tail;
    return { x: s.x + dx * w, y: s.y + dy * w, t: s.t };
  });
}

/** Shape a driver for one arm. `pie` and `robotic-pw` need no override. */
export function applyArm(driver: PIEDriver, arm: Arm): void {
  if (arm === 'robotic-line') applyRoboticLine(driver);
  else if (arm === 'stand-in') applyStandIn(driver);
}
