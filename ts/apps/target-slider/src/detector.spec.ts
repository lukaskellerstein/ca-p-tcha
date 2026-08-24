/**
 * The detector's own tests.
 *
 * Extracting it from a <script> tag into a module bought this: the rules can be
 * checked against known-shaped input directly, instead of only ever through a
 * browser and a trial run. A detector nobody can unit test is a detector whose
 * thresholds drift silently.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CalibratedProfile } from '@pie/core';
import { generateManifest, seedFrom, synthesizeHumanTraces, trimToMovement } from '@pie/core';
import { describe, expect, it } from 'vitest';
import { type DetectorSample, evaluate, extractFeatures, scoreGesture } from './detector.js';

/**
 * The cut this family is actually judged at (spec 04 §3.4).
 *
 * Read from the committed operating point rather than from a constant in the
 * source, because that is where the threshold now lives — and because a test
 * that pins the negative control against a *different* number from the one the
 * server applies is not testing the detector that runs.
 */
const CUT = (() => {
  const path = resolve(
    import.meta.dirname,
    '../../../../data/operating-points/slider.slider-1.json',
  );
  const op = JSON.parse(readFileSync(path, 'utf8'));
  const cut = op.rungs?.standard?.cut_at_fpr?.[op.primary_fpr.toFixed(2)];
  if (typeof cut !== 'number') {
    throw new Error('slider has no calibrated cut — run `npm run calibrate:detectors`');
  }
  return cut;
})();

const PROFILE: CalibratedProfile = JSON.parse(
  readFileSync('../data/profiles/ref-synthetic-0001.calibrated.json', 'utf8'),
);

/** The negative control: straight, constant speed, metronomic clock. */
function straightLine(from: DetectorSample, to: DetectorSample, steps = 38): DetectorSample[] {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const f = i / steps;
    return {
      x: Math.round(from.x + (to.x - from.x) * f),
      y: Math.round(from.y + (to.y - from.y) * f),
      t: i * 16,
    };
  });
}

describe('detector', () => {
  it('rejects a straight constant-velocity line', () => {
    const state = evaluate(straightLine({ x: 100, y: 300, t: 0 }, { x: 360, y: 308, t: 0 }), true);
    // The assertion is on the SCORE against the committed cut, not on a verdict.
    // Since spec 04 §4 the page reaches no verdict at all — it publishes what it
    // observed and the server decides — so asserting `verdict === 'fail'` here
    // would be testing the page's display, not the detector.
    expect(state.score).toBeGreaterThanOrEqual(CUT);

    // ... and names why, rather than just producing a number.
    const fired = state.rules.filter((r) => r.penalty > 0.5).map((r) => r.name);
    expect(fired).toContain('bow');
    expect(fired).toContain('peak_over_mean');
    expect(fired).toContain('velocity_cv');
  });

  it('accepts human gestures, with a false-positive rate near the 2% it was tuned for', () => {
    const traces = synthesizeHumanTraces(200, 'detector-spec');
    const scores = traces.map((t) => {
      const samples = trimToMovement(t.samples) as DetectorSample[];
      const f = extractFeatures(samples);
      return f ? scoreGesture(f).score : 1;
    });
    const rejected = scores.filter((s) => s >= CUT).length;
    expect(rejected / scores.length).toBeLessThan(0.05);
  });

  it('has no discriminative power against PIE at a calibrated 5% FPR', () => {
    // This test used to assert `rejected === 0` and passed, because the cut was
    // a hand-picked 0.5 that sat more than three times above the WORST sample
    // in the reference population — it rejected almost nothing, so of course it
    // rejected no PIE gesture either.
    //
    // Measured at the calibrated cut (0.0232, a 5% false-positive rate against
    // the stand-in): **3 of 60 = 5.0%**. The test directly above pins the
    // reference population at under 5% by construction, so PIE is flagged at
    // the same rate as the population the threshold was placed to accept.
    //
    // That is the finding, and it is worse for this family than the coverage
    // run suggested: `slider-1` is not merely permissive, it is uninformative.
    // A detector whose true-positive rate equals its false-positive rate has
    // told you nothing.
    //
    // The bound below is deliberately loose. It is a regression guard — it
    // catches a change that made the family flag everything — and it is NOT a
    // threshold tuned until the run passed, which would delete the only thing
    // that would have caught the regression (.claude/rules/06-testing.md).
    const origin = { x: 320, y: 520 };
    let rejected = 0;
    const N = 60;
    for (let i = 0; i < N; i++) {
      const m = generateManifest(
        PROFILE,
        origin,
        { x: origin.x + 260, y: origin.y },
        seedFrom('det', i),
      );
      const f = extractFeatures(m.samples as DetectorSample[]);
      if (f && scoreGesture(f).score >= CUT) rejected++;
    }
    expect(rejected / N).toBeLessThan(0.2);
  });

  it('does not count a gesture that never reached the zone as solved', () => {
    const traces = synthesizeHumanTraces(1, 'detector-spec');
    const state = evaluate(trimToMovement(traces[0].samples) as DetectorSample[], false);
    // `answered` is still the page's to decide — only the FLAG moved to the
    // server. A drag that stopped short did not answer, whatever its motion.
    expect(state.reached).toBe(false);
    expect(state.solved).toBe(false);
  });

  it('returns undetermined for a gesture too short to judge', () => {
    const state = evaluate(
      [
        { x: 0, y: 0, t: 0 },
        { x: 1, y: 0, t: 8 },
      ],
      true,
    );
    expect(state.score).toBeNull();
    expect(state.features).toBeNull();
  });

  it('measures bow as perpendicular deviation, not as chord over path length', () => {
    // A quantised diagonal is a staircase: its path length is well above its
    // chord, so a straightness ratio reads 0.96 and lets an exactly-straight
    // robot through. Perpendicular deviation is not fooled.
    const diagonal = straightLine({ x: 0, y: 0, t: 0 }, { x: 260, y: 40, t: 0 });
    const f = extractFeatures(diagonal)!;
    expect(f.bow).toBeLessThan(0.006);

    let pathLen = 0;
    for (let i = 1; i < diagonal.length; i++) {
      pathLen += Math.hypot(diagonal[i].x - diagonal[i - 1].x, diagonal[i].y - diagonal[i - 1].y);
    }
    const chord = Math.hypot(260, 40);
    expect(chord / pathLen).toBeGreaterThan(0.9); // would have slipped past
  });
});
