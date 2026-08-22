/**
 * The honeypot detector's own tests.
 *
 * The one worth reading is `catches a pixel-driven agent on timing and order,
 * not on the hidden field`. That is the prediction the family exists to test
 * (spec 03 §5.8): the trap that defines the honeypot does nothing to an agent
 * that perceives rendered pixels, because it never sees a field that is not
 * drawn. If that holds in the real runs, the honeypot is a defence aimed at a
 * threat model that has moved.
 */

import { describe, expect, it } from 'vitest';
import { evaluate, MIN_MS_PER_CHAR, orderInversions, type HoneypotFeatures } from './detector.js';

const TYPED = 60;

const HUMAN: HoneypotFeatures = {
  hidden_field_filled: 0,
  submit_latency_ms: 22_000,
  typed_characters: TYPED,
  field_order_inversions: 0,
  focus_events: 3,
  values_without_typing: 0,
  dwell_sd_ms: 21,
  flight_sd_ms: 38,
  keystrokes: TYPED,
};

describe('honeypot detector', () => {
  it('catches a DOM scraper on the hidden field', () => {
    const state = evaluate({ ...HUMAN, hidden_field_filled: 1 }, true);
    expect(state.traps).toContain('hidden');
    expect(state.flagged).toBe(true);
  });

  it('catches a machine-typed form on rhythm when all three original traps miss', () => {
    // The case the negative control actually produced, and the reason the
    // fourth trap exists: fields in order, real key events, a plausible overall
    // pace — and dwell/flight variance of zero.
    const state = evaluate(
      { ...HUMAN, submit_latency_ms: 4130, dwell_sd_ms: 0.2, flight_sd_ms: 0 },
      true,
    );
    expect(state.traps).toEqual(['rhythm']);
    expect(state.flagged).toBe(true);
  });

  it('catches a pixel-driven agent on timing and order, not on the hidden field', () => {
    // The configuration the survey predicts: it never saw the invisible input,
    // so that trap stays silent — and the other two have to do the work.
    const state = evaluate(
      {
        ...HUMAN,
        hidden_field_filled: 0,
        submit_latency_ms: TYPED * MIN_MS_PER_CHAR - 500,
        focus_events: 0,
      },
      true,
    );

    expect(state.traps).not.toContain('hidden');
    expect(state.traps).toContain('time');
    expect(state.traps).toContain('order');
    expect(state.flagged).toBe(true);
  });

  it('reports which trap fired rather than pooling them', () => {
    const hiddenOnly = evaluate({ ...HUMAN, hidden_field_filled: 1 }, true);
    const timeOnly = evaluate({ ...HUMAN, submit_latency_ms: 400 }, true);

    // Both are "caught", and they are caught by different defences aimed at
    // different adversaries. A pooled verdict would hide the only interesting
    // fact this family produces.
    expect(hiddenOnly.traps).toEqual(['hidden']);
    expect(timeOnly.traps).toEqual(['time']);
  });

  it('passes a person filling the form in visual order at human speed', () => {
    const state = evaluate(HUMAN, true);
    expect(state.traps).toEqual([]);
    expect(state.flagged).toBe(false);
    expect(state.solved).toBe(true);
  });

  it('never trips the time trap on a fast human typist', () => {
    // 20 characters per second is roughly twice a fast touch-typist. The trap
    // must have no chance of catching a person, or the family reports a false
    // positive rate instead of a finding.
    const fast = evaluate({ ...HUMAN, submit_latency_ms: TYPED * MIN_MS_PER_CHAR + 1 }, true);
    expect(fast.traps).not.toContain('time');
  });

  it('counts completion order as inversions from visual order', () => {
    expect(orderInversions([0, 1, 2])).toBe(0);
    expect(orderInversions([2, 1, 0])).toBe(3);
    expect(orderInversions([1, 0, 2])).toBe(1);
  });

  it('reports answering as free — degenerate, like the checkbox', () => {
    expect(evaluate(HUMAN, true).correct).toBe(true);
    expect(evaluate({ ...HUMAN, hidden_field_filled: 1 }, true).correct).toBe(true);
  });
});
