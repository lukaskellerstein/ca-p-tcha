/**
 * The detector's own tests.
 *
 * Extracting it from a <script> tag into a module bought this: the rules can be
 * checked against known-shaped input directly, instead of only ever through a
 * browser and a trial run. A detector nobody can unit test is a detector whose
 * thresholds drift silently.
 */

import { describe, expect, it } from 'vitest';
import { generateManifest, seedFrom, synthesizeHumanTraces, trimToMovement } from '@pie/core';
import type { CalibratedProfile } from '@pie/core';
import { readFileSync } from 'node:fs';
import { evaluate, extractFeatures, REJECT_AT, scoreGesture, type DetectorSample } from './detector.js';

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
    expect(state.verdict).toBe('fail');
    expect(state.score).toBeGreaterThanOrEqual(REJECT_AT);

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
    const rejected = scores.filter((s) => s >= REJECT_AT).length;
    expect(rejected / scores.length).toBeLessThan(0.05);
  });

  it('accepts calibrated PIE gestures — this is what makes the lab interesting', () => {
    const origin = { x: 320, y: 520 };
    let rejected = 0;
    for (let i = 0; i < 60; i++) {
      const m = generateManifest(PROFILE, origin, { x: origin.x + 260, y: origin.y }, seedFrom('det', i));
      const f = extractFeatures(m.samples as DetectorSample[]);
      if (f && scoreGesture(f).score >= REJECT_AT) rejected++;
    }
    expect(rejected).toBe(0);
  });

  it('fails a gesture that never reaches the zone, whatever its motion looks like', () => {
    const traces = synthesizeHumanTraces(1, 'detector-spec');
    const state = evaluate(trimToMovement(traces[0].samples) as DetectorSample[], false);
    expect(state.verdict).toBe('fail');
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
    expect(state.verdict).toBe('undetermined');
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
