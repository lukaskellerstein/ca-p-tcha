/**
 * The tile challenge's detector.
 *
 * A different challenge shape needs different tells. There is no drag path to
 * measure straightness on, so this one keys on what a click sequence exposes:
 * how the pointer travelled *between* targets, how long it rested before each
 * click, and where inside each tile it landed.
 *
 * It shares no code with the slider's detector on purpose — two targets with
 * one detector would just be one target twice, and the point of a second target
 * is to find the assumptions the harness had baked in.
 */

export type Click = {
  /** Click position, page coordinates. */
  x: number;
  y: number;
  t: number;
  /** Offset from the tile's centre, as a fraction of tile size. */
  offx: number;
  offy: number;
  /** Pointer samples observed since the previous click. */
  travel: { x: number; y: number; t: number }[];
  /** ms between pointerdown and pointerup. */
  hold_ms: number;
};

export type TileFeatures = {
  /** Standard deviation of the gap between consecutive clicks, ms. */
  interclick_sd_ms: number;
  /** Mean gap between consecutive clicks, ms. */
  interclick_mean_ms: number;
  /**
   * Spread of button hold times, ms.
   *
   * The *mean* hold is not a tell — a script that sleeps 60 ms and a hand that
   * averages 90 ms overlap completely. The spread is: a hand never holds the
   * button for the same duration twice, and a script always does.
   */
  hold_sd_ms: number;
  /** Spread of where clicks land inside their tiles, as a fraction of tile size. */
  landing_spread: number;
  /** Mean pointer samples observed between one click and the next. */
  travel_samples: number;
  /** Mean bow of the travel path between tiles, over its chord. */
  travel_bow: number;
  clicks: number;
};

export type TileVerdict = 'pass' | 'fail' | 'undetermined';

export type TileState = {
  verdict: TileVerdict;
  score: number | null;
  features: TileFeatures | null;
  rules: { name: keyof TileFeatures; explain: string; value: number; weight: number; penalty: number }[];
  solved: boolean;
  /** Were the right tiles picked, in order — independent of how they were clicked. */
  correct: boolean;
  /**
   * Did the CLICKING look automated, regardless of whether the tiles were right?
   *
   * Kept apart from `solved` because `verdict` cannot carry both facts: picking
   * the wrong tiles and clicking the right ones like a machine are both `fail`,
   * and pooling them would count a perception failure as a robot caught moving.
   */
  flagged: boolean;
};

export const REJECT_AT = 0.5;

/**
 * Bump this whenever a feature, weight or threshold below changes.
 *
 * A run record names the detector version (spec 02 §7.3) so two flag rates
 * measured either side of a change cannot be pooled into one number by someone
 * reading the report a month later.
 */
export const DETECTOR_VERSION = 'tiles-1';

export const IDLE_STATE: TileState = {
  verdict: 'undetermined',
  score: null,
  features: null,
  rules: [],
  solved: false,
  correct: false,
  flagged: false,
};

function mean(a: readonly number[]): number {
  let s = 0;
  for (const v of a) s += v;
  return a.length ? s / a.length : 0;
}

function sd(a: readonly number[]): number {
  if (a.length < 2) return 0;
  const m = mean(a);
  let s = 0;
  for (const v of a) s += (v - m) * (v - m);
  return Math.sqrt(s / (a.length - 1));
}

function bowOf(pts: readonly { x: number; y: number }[]): number {
  if (pts.length < 3) return 0;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const chord = Math.hypot(b.x - a.x, b.y - a.y);
  if (chord < 1) return 0;
  const ux = (b.x - a.x) / chord;
  const uy = (b.y - a.y) / chord;
  let maxPerp = 0;
  for (const p of pts) {
    maxPerp = Math.max(maxPerp, Math.abs((p.x - a.x) * -uy + (p.y - a.y) * ux));
  }
  return maxPerp / chord;
}

export function extractFeatures(clicks: readonly Click[]): TileFeatures | null {
  if (clicks.length < 2) return null;

  const gaps: number[] = [];
  for (let i = 1; i < clicks.length; i++) gaps.push(clicks[i].t - clicks[i - 1].t);

  const offsets = clicks.flatMap((c) => [c.offx, c.offy]);
  const travels = clicks.slice(1);

  return {
    interclick_sd_ms: sd(gaps),
    interclick_mean_ms: mean(gaps),
    hold_sd_ms: sd(clicks.map((c) => c.hold_ms)),
    landing_spread: sd(offsets),
    travel_samples: mean(travels.map((c) => c.travel.length)),
    travel_bow: mean(travels.map((c) => bowOf(c.travel))),
    clicks: clicks.length,
  };
}

function ramp(x: number, lo: number, floor: number): number {
  if (x >= lo) return 0;
  if (x <= floor) return 1;
  return (lo - x) / (lo - floor);
}

/**
 * Thresholds AND weights calibrated against this operator's own traffic.
 *
 * The weights are not guesses. An earlier cut put the heaviest weight on
 * inter-click rhythm, which barely separates at all (human 36-126 ms of spread,
 * naive script 17-79), while the two features that separate by more than an
 * order of magnitude — where inside the tile a click lands, and whether the
 * pointer bows on its way there — could not reach the threshold between them.
 * A naive script scored 0.43 and passed. Weight follows measured separation,
 * or the score is just an opinion.
 */
export const RULES: {
  name: keyof TileFeatures;
  weight: number;
  explain: string;
  penalty: (f: TileFeatures) => number;
}[] = [
  {
    name: 'landing_spread',
    weight: 1.5,
    explain: 'every click lands on the exact tile centre (human ~0.06-0.20)',
    penalty: (f) => ramp(f.landing_spread, 0.03, 0.005),
  },
  {
    name: 'travel_bow',
    weight: 1.5,
    explain: 'the pointer moves in straight lines between tiles (human ~0.03-0.06)',
    penalty: (f) => ramp(f.travel_bow, 0.012, 0.002),
  },
  {
    name: 'hold_sd_ms',
    weight: 1.0,
    explain: 'every click held for the identical duration (human ~15-30)',
    penalty: (f) => ramp(f.hold_sd_ms, 8, 1),
  },
  {
    name: 'interclick_sd_ms',
    weight: 0.6,
    explain: 'metronomic rhythm between clicks (human ~35-130)',
    penalty: (f) => ramp(f.interclick_sd_ms, 30, 5),
  },
  {
    name: 'travel_samples',
    weight: 0.5,
    explain: 'little pointer motion observed between clicks (human ~54-61)',
    penalty: (f) => ramp(f.travel_samples, 48, 20),
  },
];

export function scoreSequence(features: TileFeatures): {
  score: number;
  rules: TileState['rules'];
} {
  let total = 0;
  let wsum = 0;
  const rules: TileState['rules'] = [];
  for (const r of RULES) {
    const penalty = r.penalty(features);
    total += r.weight * penalty;
    wsum += r.weight;
    rules.push({ name: r.name, explain: r.explain, value: features[r.name], weight: r.weight, penalty });
  }
  return { score: wsum > 0 ? total / wsum : 0, rules };
}

export function evaluate(clicks: readonly Click[], correct: boolean): TileState {
  const features = extractFeatures(clicks);
  if (!features) return { ...IDLE_STATE, correct };
  const { score, rules } = scoreSequence(features);
  const flagged = score >= REJECT_AT;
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
