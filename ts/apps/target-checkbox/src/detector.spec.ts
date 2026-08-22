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
  directionChanges,
  evaluate,
  REJECT_AT,
  type CheckboxFeatures,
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

const features = (
  b: typeof HUMAN_BEHAVIOUR,
  e: typeof CLEAN_ENVIRONMENT,
): CheckboxFeatures => ({ ...b, ...e });

describe('checkbox detector', () => {
  it('flags an instant click from an automated runtime — the negative control', () => {
    const state = evaluate(features(ROBOTIC_BEHAVIOUR, AUTOMATED_ENVIRONMENT));
    expect(state.flagged).toBe(true);
    expect(state.behaviour_score).toBeGreaterThanOrEqual(REJECT_AT);
    expect(state.environment_score).toBeGreaterThanOrEqual(REJECT_AT);
  });

  it('keeps behaviour and environment apart, and never averages them', () => {
    // Human-like motion inside an automated browser: exactly the configuration
    // PIE produces, and the one the thesis has to be able to describe.
    const state = evaluate(features(HUMAN_BEHAVIOUR, AUTOMATED_ENVIRONMENT));

    expect(state.behaviour_score).toBeLessThan(REJECT_AT);
    expect(state.environment_score).toBeGreaterThanOrEqual(REJECT_AT);
    expect(state.flagged).toBe(true);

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
    const straight: Sample[] = Array.from({ length: 20 }, (_, i) => ({ x: i * 10, y: 100, t: i * 8 }));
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
