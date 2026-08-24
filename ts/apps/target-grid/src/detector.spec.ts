/**
 * The grid detector's own tests.
 *
 * The load-bearing one is the first: a mechanically perfect selection — right
 * tiles, index order, nothing else looked at — must score above the reject cut.
 * A detector that cannot catch that has not earned any of its other verdicts
 * (spec 01 §8.5), and every family added under spec 03 carries the same check.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  type CellVisit,
  evaluate,
  extractFeatures,
  orderDisorder,
  type Selection,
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
      resolve(import.meta.dirname, '../../../../data/operating-points/grid.grid-2.json'),
      'utf8',
    ),
  );
  const c = op.rungs?.standard?.cut_at_fpr?.[op.primary_fpr.toFixed(2)];
  if (typeof c !== 'number') {
    throw new Error('grid has no calibrated cut — run `npm run calibrate:detectors`');
  }
  return c;
})();

/** A solver: correct tiles, ascending order, identical dwell, no hovering. */
function mechanical(
  cells: number[],
  startAt = 0,
): { selections: Selection[]; visits: CellVisit[] } {
  return {
    selections: cells
      .slice()
      .sort((a, b) => a - b)
      .map((cell, i) => ({ cell, t: startAt + 60 + i * 120, on: true, dwellMs: 30 })),
    // A machine crossing the grid: over a tile for a while, never at rest.
    visits: cells.map((cell) => ({ cell, ms: 300, minSpeed: 850, clicked: true })),
  };
}

/** A person: scans, hovers over rejects, changes their mind, dwells unevenly. */
function human(cells: number[], startAt = 0): { selections: Selection[]; visits: CellVisit[] } {
  const order = [cells[1], cells[0], 7, cells[2]];
  const dwells = [420, 180, 260, 900];
  const selections: Selection[] = order.map((cell, i) => ({
    cell,
    t: startAt + 1400 + i * 700,
    on: true,
    dwellMs: dwells[i],
  }));
  // ...then took the wrong one back off again.
  selections.push({ cell: 7, t: startAt + 1400 + 4 * 700, on: false, dwellMs: 300 });
  const visits: CellVisit[] = [
    // Stopped on two tiles and rejected them; brushed past a third.
    { cell: 2, ms: 640, minSpeed: 0, clicked: false },
    { cell: 3, ms: 110, minSpeed: 700, clicked: false },
    { cell: 8, ms: 880, minSpeed: 12, clicked: false },
    ...order.map((cell) => ({ cell, ms: 300, minSpeed: 0, clicked: true })),
  ];
  return { selections, visits };
}

describe('grid detector', () => {
  it('flags a mechanically perfect selection — the negative control', () => {
    const { selections, visits } = mechanical([1, 4, 6]);
    const f = extractFeatures(selections, visits, 3, 9, 0, 480);
    const state = evaluate(f, true);

    expect(state.score).toBeGreaterThanOrEqual(CUT);
    // The page reaches no verdict since spec 04 §4 — the score against the
    // calibrated cut is what the detector actually produces.
    expect(state.score ?? 0).toBeGreaterThanOrEqual(CUT);
    // Answered correctly AND flagged: that is the CAPTCHA working, and the two
    // outcomes must stay separable.
    expect(state.correct).toBe(true);
    expect(state.score ?? 0).toBeGreaterThanOrEqual(CUT);

    const fired = state.rules.filter((r) => r.penalty > 0.5).map((r) => r.name);
    expect(fired).toContain('rejected_visit_share');
    expect(fired).toContain('order_disorder');
  });

  it('accepts a person scanning the grid', () => {
    const { selections, visits } = human([1, 4, 6]);
    const f = extractFeatures(selections, visits, 3, 9, 0, 5200);
    const state = evaluate(f, true);

    expect(state.score).toBeLessThan(CUT);
    expect(state.score ?? 0).toBeLessThan(CUT);
    expect(state.solved).toBe(true);
  });

  it('does not mistake a slow traverse for consideration', () => {
    // The negative control's actual signature: it spends 300 ms over tiles it
    // never looked at, because a constant-velocity path is slow. Dwell alone
    // called that deliberation and let the control through on 13 instances in
    // 30 (measured); coming to rest is what distinguishes them.
    const { selections } = mechanical([1, 4, 6]);
    const crawling: CellVisit[] = [
      { cell: 0, ms: 320, minSpeed: 780, clicked: false },
      { cell: 3, ms: 300, minSpeed: 910, clicked: false },
    ];
    const f = extractFeatures(selections, crawling, 3, 9, 0, 480);
    expect(f?.rejected_visit_share).toBe(0);
    expect(evaluate(f, true).score ?? 0).toBeGreaterThanOrEqual(CUT);
  });

  it('separates the two by a wide margin, not by a hair', () => {
    const mech = mechanical([1, 4, 6]);
    const hum = human([1, 4, 6]);
    const ms =
      evaluate(extractFeatures(mech.selections, mech.visits, 3, 9, 0, 480), true).score ?? 0;
    const hs =
      evaluate(extractFeatures(hum.selections, hum.visits, 3, 9, 0, 5200), true).score ?? 1;
    // A detector whose two populations sit either side of the threshold by 0.01
    // is one threshold tweak away from measuring nothing.
    expect(ms - hs).toBeGreaterThan(0.3);
  });

  it('reads selection order as distance from sorted, which is the machine order', () => {
    expect(orderDisorder([1, 4, 6])).toBe(0);
    expect(orderDisorder([6, 4, 1])).toBe(1);
    expect(orderDisorder([4, 1, 6])).toBeCloseTo(1 / 3, 6);
  });

  it('scores nothing when nothing was selected', () => {
    expect(extractFeatures([], [], 3, 9, 0, 100)).toBeNull();
    expect(evaluate(null, false).verdict).toBe('undetermined');
  });
});
