/**
 * The Experiment 02 aggregation (spec 02 §7.1, §8).
 *
 * These assertions are about the statistics rather than the HTML, because the
 * statistics are what a thesis would quote: the two outcomes stay separate, the
 * two failure modes stay separate, rates carry their interval, and a missing
 * negative control is never silently treated as a passing one.
 */

import { describe, expect, it } from 'vitest';
import {
  buildMatrix,
  type Exp02Run,
  type Exp02Trial,
  negativeControlStatus,
  summariseCell,
} from '../src/exp02.js';

const SLIDER = {
  target: 'slider',
  viewport: '756x413',
  planSource: 'agent',
  arm: 'pie',
  // Runs recorded before challenges published a rung key as 'unknown' rather
  // than being folded in with a labelled one (spec 03 §3.3).
  difficulty: 'unknown',
};

function trial(over: Partial<Exp02Trial> = {}): Exp02Trial {
  return {
    index: 0,
    target: 'slider',
    arm: 'pie',
    plan_source: 'agent',
    solved: false,
    flagged: false,
    verdict: 'fail',
    score: 0.1,
    perception_ok: true,
    attribution: 'decision_fail',
    tool_calls: ['pie_drag'],
    error: null,
    ...over,
  };
}

function run(over: Partial<Exp02Run> = {}): Exp02Run {
  const trials = over.trials ?? [];
  return {
    target: 'slider',
    arm: 'pie',
    plan_source: 'agent',
    instrument: { viewport: { width: 756, height: 413 } },
    n: trials.length,
    solved: trials.filter((t) => t.solved).length,
    flagged: trials.filter((t) => t.flagged).length,
    ...over,
    trials,
  };
}

describe('Experiment 02 cell aggregation', () => {
  it('reports solve and flag as a pair, each with its Wilson interval', () => {
    const runs = [
      run({
        trials: [
          trial({ solved: true, flagged: false, attribution: 'solved' }),
          trial({ solved: true, flagged: false, attribution: 'solved' }),
          trial({ solved: false, flagged: true, attribution: 'motion_flag' }),
        ],
      }),
    ];
    const cell = summariseCell(SLIDER, runs);

    expect(cell.solve.k).toBe(2);
    expect(cell.flag.k).toBe(1);
    expect(cell.solve.p).toBeCloseTo(2 / 3, 6);
    // The interval is the thing the thesis argues from, so it must be present
    // and must actually bracket the estimate — at N=3 it is very wide.
    expect(cell.solve.lo).toBeLessThan(cell.solve.p);
    expect(cell.solve.hi).toBeGreaterThan(cell.solve.p);
    expect(cell.solve.hi - cell.solve.lo).toBeGreaterThan(0.5);
  });

  it('never pools a perception failure with a motion flag', () => {
    const runs = [
      run({
        trials: [
          trial({ perception_ok: false, attribution: 'perception_fail', tool_calls: [] }),
          trial({ solved: false, flagged: true, attribution: 'motion_flag' }),
        ],
      }),
    ];
    const cell = summariseCell(SLIDER, runs);

    expect(cell.attribution.perception_fail).toBe(1);
    expect(cell.attribution.motion_flag).toBe(1);
    // Both are non-solves, but only the second one is evidence the detector saw
    // anything. Reporting "2 failures" would erase that distinction.
    expect(cell.solve.k).toBe(0);
    expect(cell.flag.k).toBe(1);
  });

  it('marks a cell as screening if any run pooled into it was a screening pass', () => {
    // Any, not all. A cell that mixes a screening run with a confirmation one is
    // not a confirmation cell, and the conservative label is the honest one —
    // an N=10 rate labelled "confirmation" is how a ±27-point interval ends up
    // quoted to two significant figures (spec 03 §6.2).
    const mixed = summariseCell(SLIDER, [
      run({ pass: 'screening', trials: [trial({ solved: true })] }),
      run({ pass: 'confirmation', trials: [trial({ solved: true })] }),
    ]);
    expect(mixed.screening).toBe(true);

    const clean = summariseCell(SLIDER, [run({ trials: [trial({ solved: true })] })]);
    expect(clean.screening).toBe(false);
  });

  it('counts attempted and completed trials separately', () => {
    const runs = [
      run({
        trials: [
          trial({ solved: true, attribution: 'solved' }),
          trial({ error: 'APITimeoutError: ...', attribution: 'error:timeout' }),
        ],
      }),
    ];
    const cell = summariseCell(SLIDER, runs);

    // A crashed trial dropped from the denominator would report 100% (§7.3).
    expect(cell.n).toBe(2);
    expect(cell.completed).toBe(1);
    expect(cell.solve.p).toBeCloseTo(0.5, 6);
  });

  it('groups runs into the 2x2 by plan source and delivery arm', () => {
    const runs = [
      run({ plan_source: 'oracle', arm: 'pie', trials: [trial({ plan_source: 'oracle' })] }),
      run({ plan_source: 'agent', arm: 'pie', trials: [trial()] }),
      run({
        plan_source: 'agent',
        arm: 'robotic-line',
        trials: [trial({ arm: 'robotic-line', flagged: true })],
      }),
    ];
    const cells = buildMatrix(runs);

    expect(cells.map((c) => `${c.planSource}/${c.arm}`).sort()).toEqual([
      'agent/pie',
      'agent/robotic-line',
      'oracle/pie',
    ]);
  });

  it('never pools two different challenges into one rate', () => {
    const cells = buildMatrix([
      run({ target: 'slider', trials: [trial({ solved: true, attribution: 'solved' })] }),
      run({ target: 'tiles', trials: [trial({ target: 'tiles', attribution: 'decision_fail' })] }),
    ]);

    // Same plan and same arm, different challenge: one solved and one did not,
    // and "50%" would describe neither.
    expect(cells).toHaveLength(2);
    expect(cells.find((c) => c.target === 'slider')?.solve.p).toBe(1);
    expect(cells.find((c) => c.target === 'tiles')?.solve.p).toBe(0);
  });

  it('never pools two viewports into one rate', () => {
    const cells = buildMatrix([
      run({
        instrument: { viewport: { width: 756, height: 413 } },
        trials: [trial({ solved: true, attribution: 'solved' })],
      }),
      run({
        instrument: { viewport: { width: 1280, height: 757 } },
        trials: [trial({ attribution: 'decision_fail' })],
      }),
    ]);

    // Window size decides the layout and the layout is the challenge: a wider
    // slider track is a different task, not another sample of the same one.
    expect(cells.map((c) => c.viewport).sort()).toEqual(['1280x757', '756x413']);
  });
});

describe('negative control gate (spec 01 §8.5)', () => {
  it('passes only when every robotic trial was flagged', () => {
    const cells = buildMatrix([
      run({
        arm: 'robotic-line',
        trials: [
          trial({ arm: 'robotic-line', flagged: true }),
          trial({ arm: 'robotic-line', flagged: true }),
        ],
      }),
    ]);
    expect(negativeControlStatus(cells).ok).toBe(true);
  });

  it('fails the whole run when a straight line slips through', () => {
    const cells = buildMatrix([
      run({
        arm: 'robotic-line',
        trials: [
          trial({ arm: 'robotic-line', flagged: true }),
          trial({ arm: 'robotic-line', flagged: false }),
        ],
      }),
    ]);
    const status = negativeControlStatus(cells);
    expect(status.ok).toBe(false);
    expect(status.message).toMatch(/void/i);
  });

  it('treats an ABSENT control as unverified, not as a pass', () => {
    const cells = buildMatrix([run({ arm: 'pie', trials: [trial({ solved: true })] })]);
    const status = negativeControlStatus(cells);

    // Silence is not an all-clear: with no control run, nothing has shown the
    // detector can catch an obvious robot.
    expect(status.present).toBe(false);
    expect(status.ok).toBe(false);
  });

  it("does not let one target's control vouch for another target's detector", () => {
    const cells = buildMatrix([
      run({
        target: 'slider',
        arm: 'robotic-line',
        trials: [
          trial({ arm: 'robotic-line', flagged: true }),
          trial({ arm: 'robotic-line', flagged: true }),
        ],
      }),
      run({ target: 'tiles', arm: 'pie', trials: [trial({ target: 'tiles', solved: true })] }),
    ]);
    const status = negativeControlStatus(cells);

    // The two targets carry deliberately unrelated detectors, so catching a
    // robot on the slider says nothing about the tile grid's detector.
    expect(status.ok).toBe(false);
    expect(status.message).toMatch(/tiles/);
  });
});
