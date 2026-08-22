/**
 * The object-reasoning detector (spec 03 §5.3).
 *
 * One click carries almost nothing, which is the interesting constraint. So this
 * detector reads the *approach*: how the pointer got to the object it chose, and
 * what it did on the way.
 *
 * Distinct from the slider's (which measures a drag path's straightness) and
 * from the grid's (which measures selection order across many clicks): a single
 * reach has neither. What it has is submovement structure — a hand launches
 * ballistically, undershoots, and corrects — and a history of what it passed
 * over first.
 */

export type Sample = { x: number; y: number; t: number };

export type ObjectBox = { id: number; x: number; y: number; w: number; h: number };

export type OddOneFeatures = {
  /**
   * Velocity minima on the way in.
   *
   * A hand closing on a small target produces two or more: the ballistic launch
   * undershoots and one or more corrective submovements finish the job. A
   * generated reach with a single bell has one.
   */
  submovement_count: number;
  /** Distinct non-chosen objects the pointer passed over before clicking. */
  distractor_visits: number;
  /** Challenge visible to click, ms. */
  deliberation_ms: number;
  /**
   * Did the pointer enter the scene from outside it?
   *
   * 1 if the first sample was outside the scene box, 0 if the pointer simply
   * materialised inside — which is what a driver that teleports to a coordinate
   * does, and which no hand can do.
   */
  entered_from_outside: number;
  /** Landing distance from the object's centre, as a fraction of its size. */
  landing_offset: number;
  /** Pointer samples observed in the approach. */
  approach_samples: number;
};

export type OddOneVerdict = 'pass' | 'fail' | 'undetermined';

export type OddOneState = {
  verdict: OddOneVerdict;
  score: number | null;
  features: OddOneFeatures | null;
  rules: {
    name: keyof OddOneFeatures;
    explain: string;
    value: number;
    weight: number;
    penalty: number;
  }[];
  solved: boolean;
  correct: boolean;
  flagged: boolean;
};

export const REJECT_AT = 0.5;
export const DETECTOR_VERSION = 'oddone-1';

export const IDLE_STATE: OddOneState = {
  verdict: 'undetermined',
  score: null,
  features: null,
  rules: [],
  solved: false,
  correct: false,
  flagged: false,
};

/**
 * Count submovements in a reach: peaks in the speed profile.
 *
 * Speed is smoothed first — at ~8 ms sampling, raw finite differences produce a
 * local minimum every few samples from quantisation alone, and counting those
 * would report a dozen submovements for a straight line.
 *
 * Counted as *prominent peaks* rather than as dip-and-recover cycles. An earlier
 * version looked for a drop below 40% of peak followed by a recovery above 60%,
 * and it systematically missed the case it was written for: the corrective
 * submovement is usually the LAST thing that happens, so there is no recovery
 * after it and the count stayed at 1 for every corrected reach. Prominence
 * catches a small terminal correction — which is a *low* peak, not a high one —
 * without counting sampling noise, because noise has almost no prominence.
 */
export function countSubmovements(samples: readonly Sample[]): number {
  if (samples.length < 8) return 0;
  const v: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const dt = Math.max(1e-3, (samples[i].t - samples[i - 1].t) / 1000);
    v.push(Math.hypot(samples[i].x - samples[i - 1].x, samples[i].y - samples[i - 1].y) / dt);
  }
  const k = 3;
  const smooth: number[] = [];
  for (let i = 0; i < v.length; i++) {
    let s = 0;
    let n = 0;
    for (let j = Math.max(0, i - k); j <= Math.min(v.length - 1, i + k); j++) {
      s += v[j];
      n++;
    }
    smooth.push(s / n);
  }
  const peak = Math.max(...smooth);
  if (peak <= 0) return 0;

  // Prominence: how far a local maximum stands above the higher of the two
  // valleys flanking it. A 300 px/s corrective bump after a full stop is
  // prominent even though it is a quarter of the ballistic peak; a 20 px/s
  // wobble on the plateau is not.
  const MIN_PROMINENCE = 0.18;
  const MIN_HEIGHT = 0.06;
  let count = 0;
  for (let i = 1; i < smooth.length - 1; i++) {
    if (smooth[i] < smooth[i - 1] || smooth[i] <= smooth[i + 1]) continue;
    if (smooth[i] < MIN_HEIGHT * peak) continue;
    // Prominence to the HIGHER of the two flanking valleys, which is what stops
    // every wobble on a descending flank from counting: on that side the scan
    // runs into the taller peak it came from.
    //
    // A flank that reaches the end of the trace without meeting a taller peak is
    // grounded at zero rather than at the last sample — a gesture begins and
    // ends at rest, and treating the truncated tail as a plateau made every
    // terminal correction (the one this function exists to find) invisible.
    const flank = (step: -1 | 1): number => {
      let valley = smooth[i];
      for (let j = i + step; j >= 0 && j < smooth.length; j += step) {
        if (smooth[j] > smooth[i]) return valley;
        valley = Math.min(valley, smooth[j]);
      }
      return 0;
    };
    if ((smooth[i] - Math.max(flank(-1), flank(1))) / peak >= MIN_PROMINENCE) count++;
  }
  // A reach that never dips at all is still one submovement.
  return Math.max(1, count);
}

export function extractFeatures(
  approach: readonly Sample[],
  chosen: ObjectBox | null,
  others: readonly ObjectBox[],
  scene: { x: number; y: number; w: number; h: number },
  shownAt: number,
  clickedAt: number,
): OddOneFeatures | null {
  if (!chosen || approach.length < 4) return null;

  const inside = (b: { x: number; y: number; w: number; h: number }, s: Sample) =>
    s.x >= b.x && s.x <= b.x + b.w && s.y >= b.y && s.y <= b.y + b.h;

  const visited = new Set<number>();
  for (const s of approach) {
    for (const o of others) if (inside(o, s)) visited.add(o.id);
  }

  const first = approach[0];
  const last = approach[approach.length - 1];

  return {
    submovement_count: countSubmovements(approach),
    distractor_visits: visited.size,
    deliberation_ms: Math.max(0, clickedAt - shownAt),
    entered_from_outside: inside(scene, first) ? 0 : 1,
    landing_offset:
      Math.hypot(last.x - (chosen.x + chosen.w / 2), last.y - (chosen.y + chosen.h / 2)) /
      Math.max(1, Math.max(chosen.w, chosen.h)),
    approach_samples: approach.length,
  };
}

function ramp(x: number, lo: number, floor: number): number {
  if (x >= lo) return 0;
  if (x <= floor) return 1;
  return (lo - x) / (lo - floor);
}

/**
 * `decisive` rules are shown but kept out of the weighted mean.
 *
 * The same split the typing families arrived at, for the same measured reason.
 * Every rule below except one fires for BOTH arms — PIE produces a single
 * ballistic reach with no correction, and its approach sample count sits inside
 * the human band — so the mean lands the control at 0.499-0.526, straddling the
 * cut and flagging four trials in five by luck of the page-load time. A detector
 * whose control sits within 0.03 of its own threshold is one tweak away from
 * measuring nothing.
 *
 * The separation is real and it is entirely in one feature: the naive arm lands
 * 0.0029 of an object width from the centre, *identically on every trial*,
 * because it aims at the geometric centre; PIE lands 0.11-0.19. Landing inside
 * 1% of an exact centre is not a hand — the driver's own randomised aim scatters
 * by about an eighth of the box, and a person scatters more — so it is proof,
 * and proof belongs in an OR rather than an average.
 */
export const RULES: {
  name: keyof OddOneFeatures;
  weight: number;
  explain: string;
  decisive?: boolean;
  penalty: (f: OddOneFeatures) => number;
}[] = [
  {
    name: 'landing_offset',
    weight: 0,
    decisive: true,
    explain:
      'the click landed on the object’s exact geometric centre (spec 01 §10) — measured, ' +
      'the naive arm hits the same sub-pixel point every single trial',
    penalty: (f) => (f.landing_offset < 0.01 ? 1 : 0),
  },
  {
    name: 'approach_samples',
    weight: 1.4,
    explain: 'almost no pointer motion arrived before the click',
    penalty: (f) => ramp(f.approach_samples, 40, 4),
  },
  {
    name: 'submovement_count',
    weight: 1.2,
    explain: 'one clean ballistic reach with no corrective submovement (a hand undershoots)',
    penalty: (f) => ramp(f.submovement_count, 2, 1),
  },
  {
    name: 'deliberation_ms',
    weight: 1.0,
    explain: 'clicked before the scene could have been read and reasoned about',
    penalty: (f) => ramp(f.deliberation_ms, 1200, 200),
  },
  {
    name: 'entered_from_outside',
    weight: 0.9,
    explain: 'the pointer materialised inside the scene instead of travelling into it',
    penalty: (f) => (f.entered_from_outside > 0 ? 0 : 1),
  },
  {
    // Kept as EVIDENCE too, at a much looser threshold: landing suspiciously
    // near a centre without being exactly on it is worth something, and is not
    // proof of anything.
    name: 'landing_offset',
    weight: 1.0,
    explain: 'landed very close to the object’s centre',
    penalty: (f) => ramp(f.landing_offset, 0.04, 0.01),
  },
  {
    name: 'distractor_visits',
    weight: 0.6,
    explain: 'the pointer never passed over an object it rejected',
    penalty: (f) => (f.distractor_visits > 0 ? 0 : 1),
  },
];

export function scoreApproach(features: OddOneFeatures): {
  score: number;
  rules: OddOneState['rules'];
} {
  let total = 0;
  let wsum = 0;
  const rules: OddOneState['rules'] = [];
  for (const r of RULES) {
    const penalty = r.penalty(features);
    if (!r.decisive) {
      total += r.weight * penalty;
      wsum += r.weight;
    }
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

/** Facts that settle it on their own, whatever the weighted score says. */
export function decisiveFacts(features: OddOneFeatures): string[] {
  return RULES.filter((r) => r.decisive && r.penalty(features) > 0).map((r) => r.name);
}

export function evaluate(features: OddOneFeatures | null, correct: boolean): OddOneState {
  if (!features) return { ...IDLE_STATE, correct };
  const { score, rules } = scoreApproach(features);
  const flagged = score >= REJECT_AT || decisiveFacts(features).length > 0;
  const solved = correct && !flagged;
  return {
    verdict: !correct ? 'fail' : solved ? 'pass' : 'fail',
    score,
    features,
    rules,
    solved,
    correct,
    flagged,
  };
}
