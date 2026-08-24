/**
 * The object-reasoning detector's own tests.
 *
 * Same load-bearing check as every family: a mechanical approach must be
 * flagged. Here that means a teleport — the pointer materialising on the answer
 * with no travel — and a single clean ballistic reach with no correction.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  countSubmovements,
  decisiveFacts,
  evaluate,
  extractFeatures,
  type Sample,
} from './detector.js';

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
      resolve(import.meta.dirname, '../../../../data/operating-points/oddone.oddone-1.json'),
      'utf8',
    ),
  );
  const c = op.rungs?.standard?.cut_at_fpr?.[op.primary_fpr.toFixed(2)];
  if (typeof c !== 'number') {
    throw new Error('oddone has no calibrated cut — run `npm run calibrate:detectors`');
  }
  return c;
})();

const SCENE = { x: 100, y: 100, w: 560, h: 300 };
const TARGET = { id: 3, x: 400, y: 200, w: 92, h: 92 };
const OTHERS = [
  { id: 0, x: 120, y: 140, w: 92, h: 92 },
  { id: 1, x: 260, y: 140, w: 92, h: 92 },
  { id: 2, x: 260, y: 260, w: 92, h: 92 },
];

/** A driver: no travel at all, landing on the exact centre. */
function teleport(): Sample[] {
  const centre = { x: TARGET.x + TARGET.w / 2, y: TARGET.y + TARGET.h / 2 };
  return [0, 8, 16, 24].map((t) => ({ ...centre, t }));
}

/**
 * A hand: enters the scene, passes over a distractor, overshoots, pauses, then
 * makes a small fast correction back onto the target.
 *
 * The pause matters. A decelerating ramp straight onto the target is physically
 * ONE submovement, however slow its tail; what makes a correction a second
 * submovement is that the hand stops and re-accelerates.
 */
function reach(): Sample[] {
  const out: Sample[] = [];
  let t = 0;
  const push = (x: number, y: number) => {
    out.push({ x, y, t });
    t += 8;
  };
  // In from outside the scene, across a distractor, minimum-jerk shaped.
  const bell = (i: number, n: number) => {
    const f = i / n;
    return 10 * f ** 3 - 15 * f ** 4 + 6 * f ** 5;
  };
  for (let i = 0; i <= 44; i++) {
    const s = bell(i, 44);
    push(40 + 460 * s, 90 + 165 * s);
  }
  // Stopped, just past the target.
  for (let i = 0; i < 6; i++) push(500, 255);
  // A small, fast corrective submovement back onto it.
  for (let i = 0; i <= 10; i++) {
    const s = bell(i, 10);
    push(500 - 54 * s, 255 - 8 * s);
  }
  return out;
}

describe('oddone detector', () => {
  it('flags a teleport onto the answer — the negative control', () => {
    const f = extractFeatures(teleport(), TARGET, OTHERS, SCENE, 0, 60);
    const state = evaluate(f, true);

    expect(state.score).toBeGreaterThanOrEqual(CUT);
    // The page reaches no verdict since spec 04 §4 — the score against the
    // calibrated cut is what the detector actually produces.
    expect(state.score ?? 0).toBeGreaterThanOrEqual(CUT);
    const fired = state.rules.filter((r) => r.penalty > 0.5).map((r) => r.name);
    expect(fired).toContain('approach_samples');
    expect(fired).toContain('deliberation_ms');
    // And the decisive one: aiming at a geometric centre is proof, so this
    // trial is flagged whatever the weighted mean says.
    expect(decisiveFacts(f!)).toContain('landing_offset');
  });

  it('accepts a hand that entered the scene, considered, overshot and corrected', () => {
    const f = extractFeatures(reach(), TARGET, OTHERS, SCENE, 0, 2600);
    const state = evaluate(f, true);

    expect(f?.entered_from_outside).toBe(1);
    expect(f?.submovement_count).toBeGreaterThanOrEqual(2);
    expect(state.score).toBeLessThan(CUT);
    expect(state.solved).toBe(true);
  });

  it('counts one submovement for a single smooth reach and more for a corrected one', () => {
    const smooth: Sample[] = Array.from({ length: 40 }, (_, i) => ({
      x: 100 + 300 * Math.sin((Math.PI * i) / 78),
      y: 200,
      t: i * 8,
    }));
    expect(countSubmovements(smooth)).toBe(1);
    expect(countSubmovements(reach())).toBeGreaterThan(1);
  });

  it('keeps a wrong answer distinguishable from a flagged one', () => {
    // Wrong object, but moved like a hand: answered false, flagged false. That
    // is a perception failure, and pooling it with a motion flag is the one
    // conflation the two-outcome record exists to prevent.
    const state = evaluate(extractFeatures(reach(), TARGET, OTHERS, SCENE, 0, 2600), false);
    expect(state.correct).toBe(false);
    expect(state.score ?? 0).toBeLessThan(CUT);
  });
});
