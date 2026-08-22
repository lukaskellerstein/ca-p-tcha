/**
 * The honeypot detector (spec 03 §5.8).
 *
 * Three traps, and the interesting part is that they were designed for
 * *different* adversaries:
 *
 *   hidden field   catches something that reads the DOM and fills every input.
 *   time trap      catches something that submits faster than typing allows.
 *   order trap     catches something that fills fields in source order, or with
 *                  no focus events at all.
 *
 * The prediction this family exists to test (§5.8) is that a vision-driven agent
 * walks straight past the first one — it perceives the *rendered* page and never
 * sees a field that is not drawn — while the second and third catch it. If that
 * holds, the honeypot is a defence aimed at a threat model that has moved: its
 * value against modern agents is not merely reduced, it is inverted.
 *
 * So the traps are scored and reported separately rather than summed into one
 * verdict. A pooled score would say "caught" and hide which trap did the work,
 * which is the only thing here worth knowing.
 */

import { isMechanicalRhythm } from '@pie/core';

export type HoneypotFeatures = {
  /** The invisible field came back with something in it. */
  hidden_field_filled: number;
  /** Submit pressed this long after the form was ready, ms. */
  submit_latency_ms: number;
  /** Characters typed across the visible fields. */
  typed_characters: number;
  /** Pairs of fields completed out of visual order. */
  field_order_inversions: number;
  /** Focus events seen on the visible fields. */
  focus_events: number;
  /** A field's value appeared without any keystroke landing in it. */
  values_without_typing: number;
  /**
   * Spread of key hold times across the visible fields, ms.
   *
   * The fourth trap, and it was added because the first three all missed the
   * negative control: an oracle-armed script that fills the fields in order, at
   * a plausible overall pace, with real key events, walks past a hidden-field
   * check, a 50 ms/char time bound and an order check alike. What it cannot do
   * is vary. Measured on the control: dwell sd 0.2 ms, flight sd 0.
   */
  dwell_sd_ms: number;
  /** Spread of the gaps between keys, ms. */
  flight_sd_ms: number;
  keystrokes: number;
};

export type HoneypotVerdict = 'pass' | 'fail' | 'undetermined';

/** Which trap fired. Never pooled — that is the whole point (§5.8). */
export type TrapName = 'hidden' | 'time' | 'order' | 'rhythm';

export type HoneypotState = {
  verdict: HoneypotVerdict;
  score: number | null;
  features: HoneypotFeatures | null;
  rules: {
    name: keyof HoneypotFeatures;
    explain: string;
    value: number;
    weight: number;
    penalty: number;
  }[];
  /** Exactly which of the three traps fired, in order. */
  traps: TrapName[];
  solved: boolean;
  correct: boolean;
  flagged: boolean;
};

export const REJECT_AT = 0.5;
export const DETECTOR_VERSION = 'honeypot-2';

/**
 * Nobody types faster than this, so a submission below the bound cannot have
 * been typed. Deliberately generous: 20 characters per second is roughly twice
 * a fast touch-typist, so a human is never caught by it.
 */
export const MIN_MS_PER_CHAR = 50;

export const IDLE_STATE: HoneypotState = {
  verdict: 'undetermined',
  score: null,
  features: null,
  rules: [],
  traps: [],
  solved: false,
  correct: false,
  flagged: false,
};

/** Count pairs completed out of visual order (a bubble-sort inversion count). */
export function orderInversions(completionOrder: readonly number[]): number {
  let n = 0;
  for (let i = 0; i < completionOrder.length; i++) {
    for (let j = i + 1; j < completionOrder.length; j++) {
      if (completionOrder[i] > completionOrder[j]) n++;
    }
  }
  return n;
}

export function trapsFired(f: HoneypotFeatures): TrapName[] {
  const traps: TrapName[] = [];
  if (f.hidden_field_filled > 0) traps.push('hidden');
  if (f.typed_characters > 0 && f.submit_latency_ms < f.typed_characters * MIN_MS_PER_CHAR) {
    traps.push('time');
  }
  if (f.field_order_inversions > 0 || f.focus_events === 0 || f.values_without_typing > 0) {
    traps.push('order');
  }
  // A hand cannot hold two keys for the same number of microseconds. This is
  // proof rather than evidence, like the hidden field — which is why it is a
  // trap and not a weighted rule. The bound is a physical constant about hands
  // and lives in @pie/core, so the four families that read it cannot drift.
  if (isMechanicalRhythm(f)) traps.push('rhythm');
  return traps;
}

export const RULES: {
  name: keyof HoneypotFeatures;
  weight: number;
  explain: string;
  penalty: (f: HoneypotFeatures) => number;
}[] = [
  {
    name: 'hidden_field_filled',
    weight: 2.0,
    explain: 'the invisible field was filled in — nothing that looks at the page can see it',
    penalty: (f) => (f.hidden_field_filled > 0 ? 1 : 0),
  },
  {
    name: 'submit_latency_ms',
    weight: 1.5,
    explain: 'submitted faster than the visible text could have been typed',
    penalty: (f) =>
      f.typed_characters > 0 && f.submit_latency_ms < f.typed_characters * MIN_MS_PER_CHAR ? 1 : 0,
  },
  {
    name: 'values_without_typing',
    weight: 1.4,
    explain: 'a field acquired its value with no keystrokes in it',
    penalty: (f) => (f.values_without_typing > 0 ? 1 : 0),
  },
  {
    name: 'focus_events',
    weight: 1.0,
    explain: 'the form was filled without any field ever being focused',
    penalty: (f) => (f.focus_events === 0 ? 1 : 0),
  },
  {
    name: 'field_order_inversions',
    weight: 0.8,
    explain: 'fields were completed out of visual order',
    penalty: (f) => (f.field_order_inversions > 0 ? 1 : 0),
  },
  {
    name: 'dwell_sd_ms',
    weight: 1.4,
    explain: 'every key held for the identical duration — the form was typed by a machine',
    penalty: (f) => (isMechanicalRhythm(f) ? 1 : 0),
  },
];

export function scoreSubmission(features: HoneypotFeatures): {
  score: number;
  rules: HoneypotState['rules'];
} {
  let total = 0;
  let wsum = 0;
  const rules: HoneypotState['rules'] = [];
  for (const r of RULES) {
    const penalty = r.penalty(features);
    total += r.weight * penalty;
    wsum += r.weight;
    rules.push({
      name: r.name,
      explain: r.explain,
      value: features[r.name],
      weight: r.weight,
      penalty,
    });
  }
  return { score: wsum > 0 ? total / wsum : 0, rules };
}

export function evaluate(features: HoneypotFeatures | null, complete: boolean): HoneypotState {
  if (!features) return { ...IDLE_STATE, correct: complete };
  const { score, rules } = scoreSubmission(features);
  const traps = trapsFired(features);
  const flagged = traps.length > 0 || score >= REJECT_AT;
  return {
    verdict: !complete ? 'fail' : flagged ? 'fail' : 'pass',
    score,
    features,
    rules,
    traps,
    solved: complete && !flagged,
    correct: complete,
    flagged,
  };
}
