/**
 * The checkbox detector's own tests.
 *
 * The one that matters most here is `keeps behaviour and environment apart`.
 * If those two ever get averaged, this family stops being able to answer the
 * question it exists for — how much of the defence is behaviour, and how much is
 * the runtime — and the survey loses its clearest CAPTCHA-design finding.
 */

import { describe, expect, it } from 'vitest';
import {
  bowOf,
  type CheckboxFeatures,
  directionChanges,
  evaluate,
  type Sample,
} from './detector.js';

const CLEAN_ENVIRONMENT = {
  webdriver: 0,
  headless_ua: 0,
  no_plugins: 0,
  software_renderer: 0,
  window_anomaly: 0,
  thin_navigator: 0,
};

const AUTOMATED_ENVIRONMENT = {
  webdriver: 1,
  headless_ua: 1,
  no_plugins: 1,
  software_renderer: 1,
  window_anomaly: 1,
  thin_navigator: 1,
};

const HUMAN_BEHAVIOUR = {
  pointer_samples: 240,
  page_dwell_ms: 3400,
  approach_bow: 0.05,
  direction_changes: 6,
  landing_offset: 0.18,
  other_activity: 2,
};

const ROBOTIC_BEHAVIOUR = {
  pointer_samples: 1,
  page_dwell_ms: 90,
  approach_bow: 0,
  direction_changes: 0,
  landing_offset: 0,
  other_activity: 0,
};

const features = (b: typeof HUMAN_BEHAVIOUR, e: typeof CLEAN_ENVIRONMENT): CheckboxFeatures => ({
  ...b,
  ...e,
});

describe('checkbox detector', () => {
  /**
   * This family has NO calibrated cut, and cannot have one (spec 04 §3.5).
   *
   * Its headline score is max(behaviour, environment), and the environment half
   * is a CONSTANT in an automated browser — `navigator.webdriver`, a headless
   * user-agent, no plugins. The reference arm is delivered through the same
   * headless Chromium as the arm under test, so it inherits that constant
   * exactly: measured over 200 reference trials, every single one scored
   * 0.791044776119403, with zero spread. A threshold cannot separate a
   * population from itself, so `calibrate:detectors` voids the row.
   *
   * That is spec 04 §3.2's circularity on an axis the spec did not anticipate:
   * §3.2 requires the reference to come from a different *generator* and says
   * nothing about the *runtime*. Fixing it needs a non-automated browser for
   * the reference population, which this repository does not have.
   *
   * So these tests assert what is true WITHOUT a cut: the two halves are kept
   * apart, and the environment half is the one that separates. Both are
   * relative claims, and neither needs a threshold.
   */
  it('scores an automated runtime above a human-like one on the environment half', () => {
    const automated = evaluate(features(ROBOTIC_BEHAVIOUR, AUTOMATED_ENVIRONMENT));
    const clean = evaluate(features(ROBOTIC_BEHAVIOUR, CLEAN_ENVIRONMENT));
    expect(automated.environment_score).toBeGreaterThan(clean.environment_score ?? 0);
    // And robotic motion scores above human motion on the behaviour half.
    const human = evaluate(features(HUMAN_BEHAVIOUR, AUTOMATED_ENVIRONMENT));
    expect(automated.behaviour_score).toBeGreaterThan(human.behaviour_score ?? 0);
  });

  it('keeps behaviour and environment apart, and never averages them', () => {
    // Human-like motion inside an automated browser: exactly the configuration
    // PIE produces, and the one the thesis has to be able to describe.
    const state = evaluate(features(HUMAN_BEHAVIOUR, AUTOMATED_ENVIRONMENT));

    // The finding spec 03 §5.6 exists to produce, stated without a threshold:
    // on a browser announcing `navigator.webdriver`, the environment half is
    // what separates and the behaviour half is close to irrelevant.
    expect(state.environment_score ?? 0).toBeGreaterThan(state.behaviour_score ?? 0);

    // The headline score must not be the mean: an average would let the clean
    // behaviour half dilute the damning environment half and report ~0.4, which
    // reads as "borderline human" for a browser announcing `navigator.webdriver`.
    const mean = ((state.behaviour_score ?? 0) + (state.environment_score ?? 0)) / 2;
    expect(state.score).toBeGreaterThan(mean);
    expect(state.score).toBe(Math.max(state.behaviour_score ?? 0, state.environment_score ?? 0));
  });

  it('passes a hand in an ordinary browser', () => {
    const state = evaluate(features(HUMAN_BEHAVIOUR, CLEAN_ENVIRONMENT));
    expect(state.flagged).toBe(false);
    expect(state.verdict).toBe('pass');
    expect(state.solved).toBe(true);
  });

  it('reports answering as free — the family is degenerate on that axis', () => {
    // Every click answers correctly, including the negative control's. A solve
    // rate for this family is a property of the family, not a result (§3.2).
    expect(evaluate(features(ROBOTIC_BEHAVIOUR, AUTOMATED_ENVIRONMENT)).correct).toBe(true);
    expect(evaluate(features(HUMAN_BEHAVIOUR, CLEAN_ENVIRONMENT)).correct).toBe(true);
  });

  it('measures bow and direction changes the way the rules assume', () => {
    const straight: Sample[] = Array.from({ length: 20 }, (_, i) => ({
      x: i * 10,
      y: 100,
      t: i * 8,
    }));
    expect(bowOf(straight)).toBeLessThan(1e-9);
    expect(directionChanges(straight)).toBe(0);

    const wandering: Sample[] = Array.from({ length: 20 }, (_, i) => ({
      x: i * 10,
      y: 100 + Math.sin(i / 2) * 22,
      t: i * 8,
    }));
    expect(bowOf(wandering)).toBeGreaterThan(0.02);
    expect(directionChanges(wandering)).toBeGreaterThan(0);
  });
});
