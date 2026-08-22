/**
 * The puzzle detector's own tests.
 *
 * The interesting assertion is the second one: **landing exactly right is the
 * tell.** A drag that ends on zero error, with no hunting and no pause before
 * release, is flagged even though it answered perfectly — which is the whole
 * argument for why a precision challenge measures something a reach challenge
 * does not.
 */

import { describe, expect, it } from 'vitest';
import { evaluate, extractFeatures, REJECT_AT, type Sample } from './detector.js';

/** A driver: constant speed, straight to the coordinate, stop, release. */
function mechanicalDrag(distance = 220): Sample[] {
  return Array.from({ length: 30 }, (_, i) => ({
    x: 100 + (distance * i) / 29,
    y: 300,
    t: i * 16,
  }));
}

/** A hand: accelerates, decelerates into the gap, overshoots, comes back. */
function humanDrag(distance = 220): Sample[] {
  const out: Sample[] = [];
  let t = 0;
  const push = (x: number) => {
    out.push({ x, y: 300 + Math.sin(x / 40) * 1.2, t });
    t += 8;
  };
  // Ballistic, minimum-jerk-ish, overshooting by ~9 px.
  const n = 46;
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    const s = 10 * f ** 3 - 15 * f ** 4 + 6 * f ** 5;
    push(100 + (distance + 9) * s);
  }
  // Hunt back onto it, twice.
  for (let i = 1; i <= 6; i++) push(100 + distance + 9 - i * 2.2);
  for (let i = 1; i <= 3; i++) push(100 + distance - 4.2 + i * 1.1);
  return out;
}

describe('puzzle detector', () => {
  it('flags a mechanically perfect drag — the negative control', () => {
    const f = extractFeatures(mechanicalDrag(), 0, 4);
    const state = evaluate(f, true);

    expect(state.score).toBeGreaterThanOrEqual(REJECT_AT);
    expect(state.flagged).toBe(true);
    const fired = state.rules.filter((r) => r.penalty > 0.5).map((r) => r.name);
    expect(fired).toContain('final_error_px');
    expect(fired).toContain('terminal_corrections');
  });

  it('treats landing on exactly zero error as suspicious, not as excellent', () => {
    const exact = evaluate(extractFeatures(mechanicalDrag(), 0, 4), true);
    const scattered = evaluate(extractFeatures(humanDrag(), -1.9, 180), true);

    expect(exact.correct).toBe(true);
    expect(scattered.correct).toBe(true);
    // Both answered. Only one looked like a hand doing it.
    expect(exact.flagged).toBe(true);
    expect(scattered.flagged).toBe(false);
  });

  it('accepts a hand that hunted its way into the gap', () => {
    const f = extractFeatures(humanDrag(), -1.9, 180);
    expect(f?.terminal_corrections).toBeGreaterThanOrEqual(1);
    expect(f?.approach_decel_ratio).toBeLessThan(0.55);
    expect(evaluate(f, true).score).toBeLessThan(REJECT_AT);
  });

  it('scores nothing from a drag too short to describe', () => {
    expect(extractFeatures([{ x: 1, y: 1, t: 0 }], 0, 0)).toBeNull();
    expect(evaluate(null, true).verdict).toBe('undetermined');
  });

  it('flags a two-event drag rather than abstaining on it', () => {
    // The fail-open regression. Playwright's own input is one move, a press,
    // one move and a release: the page sees two pointer events. A detector
    // that returns `null` there returns `flagged: false`, so the crudest
    // automation in the repo becomes the only input it never judges — measured
    // 5/5 unflagged before the floor came down to two samples.
    const f = extractFeatures(
      [
        { x: 100, y: 300, t: 0 },
        { x: 320, y: 300, t: 16 },
      ],
      0,
      0,
    );
    expect(f).not.toBeNull();
    expect(f!.drag_samples).toBe(2);

    const state = evaluate(f, true);
    expect(state.flagged).toBe(true);
    expect(state.verdict).toBe('fail');
    // And for the right reasons: no hunting, no dwell, no events, dead-on.
    const fired = state.rules.filter((r) => r.penalty > 0.5).map((r) => r.name);
    expect(fired).toContain('drag_samples');
    expect(fired).toContain('dwell_before_release_ms');
  });

  it('separates a drawn release dwell from a fixed one', () => {
    // The feature the page used to compute against itself, so it read 0 for
    // every arm and for a hand alike. These are the two gaps measured off the
    // live page: PIE draws ~121 ms from the profile's pause distribution, the
    // naive control sleeps a constant 60 ms.
    const drawn = evaluate(extractFeatures(humanDrag(), -1.9, 121), true);
    const fixed = evaluate(extractFeatures(mechanicalDrag(), 1, 60), true);

    const dwellOf = (s: typeof drawn) =>
      s.rules.find((r) => r.name === 'dwell_before_release_ms')!.penalty;

    // A gap past the bound costs nothing; a fixed 60 ms costs about half.
    expect(dwellOf(drawn)).toBe(0);
    expect(dwellOf(fixed)).toBeGreaterThan(0.5);
    // The separation is not decorative: it is what keeps the control caught.
    expect(fixed.flagged).toBe(true);
    expect(drawn.flagged).toBe(false);
  });
});
