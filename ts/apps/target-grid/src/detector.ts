/**
 * The image-grid detector (spec 03 §5.2).
 *
 * Deliberately NOT keyed on motion. The tile challenge already measures how the
 * pointer travels between clicks, and a second detector reading the same
 * features would make this family a second `/tiles` — nine correlated flag rates
 * dressed up as a survey (§3.4).
 *
 * What this one reads is **deliberation**: what the pointer looked at, in what
 * order, and for how long. A person scans a grid, hovers over tiles they end up
 * rejecting, changes their mind, and lingers longer on the ambiguous ones. A
 * solver that has already classified the image emits the correct indices in
 * ascending order, never visits a rejected tile, and dwells on each one for the
 * same length of time.
 *
 * That is the interesting claim this family exists to test: attention is not
 * something a motor model can synthesise. PIE moves the pointer beautifully and
 * still visits only the answers.
 */

export type CellVisit = {
  cell: number;
  /** ms the pointer spent over this cell before leaving it. */
  ms: number;
  /**
   * The slowest the pointer got while it was over this cell, px/s.
   *
   * Dwell alone cannot tell consideration from crossing, and the difference is
   * not academic: measured over 30 instances, a straight constant-velocity
   * traverse lingered long enough on intermediate tiles to read as deliberation
   * on 13 of them, and the negative control went unflagged 43% of the time. A
   * hand that is deciding about a tile *stops* on it; a crawl never does.
   */
  minSpeed: number;
  /** Did the visit end in a click? */
  clicked: boolean;
};

export type Selection = {
  cell: number;
  t: number;
  /** false when the click removed a previous selection. */
  on: boolean;
  /** Pointer dwell over the cell immediately before this click, ms. */
  dwellMs: number;
};

export type GridFeatures = {
  /**
   * How far the click order departs from ascending tile index, in [0, 1].
   *
   * Zero means the answers were emitted in index order, which is what a program
   * iterating over a list does and what a human essentially never does across
   * a whole grid.
   */
  order_disorder: number;
  /** Tiles hovered for a real moment and then not selected, as a share of the non-answers. */
  rejected_visit_share: number;
  /** How many selections were undone. */
  deselections: number;
  /** Coefficient of variation of the pre-click dwell across selections. */
  dwell_cv: number;
  /** From the challenge appearing to the first selection, ms. */
  time_to_first_ms: number;
  /** From the last selection to pressing verify, ms. */
  verify_latency_ms: number;
  selections: number;
};

export type GridVerdict = 'pass' | 'fail' | 'undetermined';

export type GridState = {
  verdict: GridVerdict;
  score: number | null;
  features: GridFeatures | null;
  rules: { name: keyof GridFeatures; explain: string; value: number; weight: number; penalty: number }[];
  solved: boolean;
  /** Were exactly the right tiles selected, independent of how they were chosen? */
  correct: boolean;
  /** Did the CHOOSING look automated, whatever was chosen? */
  flagged: boolean;
};

export const REJECT_AT = 0.5;

/**
 * Bump whenever a feature, weight or threshold below changes (spec 02 §7.3).
 *
 * `grid-2` adds the resting condition to `rejected_visit_share`. The bump is not
 * bookkeeping: `grid-1` flagged the negative control on 17 of 30 instances and
 * this one is meant to flag all 30, so the two rates describe different
 * detectors and must never be pooled by someone reading the report later.
 */
export const DETECTOR_VERSION = 'grid-2';

export const IDLE_STATE: GridState = {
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

/**
 * Normalised Kendall tau distance between the click order and ascending index.
 *
 * Counting inversions rather than comparing to a "human order" template,
 * because there is no such template — people scan differently. What there *is*
 * is a machine order: sorted. Distance from sorted is the measurable thing.
 */
export function orderDisorder(cells: readonly number[]): number {
  const n = cells.length;
  if (n < 2) return 0;
  let inversions = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) if (cells[i] > cells[j]) inversions++;
  }
  return inversions / ((n * (n - 1)) / 2);
}

export function extractFeatures(
  selections: readonly Selection[],
  visits: readonly CellVisit[],
  answerCount: number,
  cellCount: number,
  shownAt: number,
  verifiedAt: number,
): GridFeatures | null {
  if (selections.length === 0) return null;

  // The ORDER they were picked in, including any later taken back off: a
  // change of mind is part of how a person works through a grid, and dropping
  // it would erase the very thing `deselections` counts.
  const selectedCells = selections.filter((s) => s.on).map((s) => s.cell);
  const dwells = selections.map((s) => s.dwellMs).filter((d) => d > 0);
  const m = mean(dwells);

  // Crossing a tile is not considering it, and neither is crawling across it.
  //
  // Two conditions, because each alone was measured to fail. A 60 ms dwell bound
  // counted every traverse as a look. Raising it to 250 ms fixed the pinned
  // instance and still let the negative control through on 13 instances in 30,
  // because a constant-velocity path is *slow*: it can spend a third of a second
  // over a tile it never considered. What a person does that a crawl does not is
  // STOP. So a look is a long dwell that also came to rest.
  const CONSIDERED_MS = 250;
  const RESTING_PX_S = 100;
  const considered = new Set(
    visits
      .filter((v) => v.ms >= CONSIDERED_MS && v.minSpeed < RESTING_PX_S && !v.clicked)
      .map((v) => v.cell),
  );
  const rejectable = Math.max(1, cellCount - answerCount);

  return {
    order_disorder: orderDisorder(selectedCells),
    rejected_visit_share: considered.size / rejectable,
    deselections: selections.filter((s) => !s.on).length,
    dwell_cv: m > 0 ? sd(dwells) / m : 0,
    time_to_first_ms: Math.max(0, selections[0].t - shownAt),
    verify_latency_ms: Math.max(0, verifiedAt - selections[selections.length - 1].t),
    selections: selections.length,
  };
}

function ramp(x: number, lo: number, floor: number): number {
  if (x >= lo) return 0;
  if (x <= floor) return 1;
  return (lo - x) / (lo - floor);
}

/**
 * Weights follow what separates, not what sounds convincing.
 *
 * The two heavy ones are the two a motor model cannot fix: a solver that knows
 * the answer emits it in index order and never looks anywhere else. Timing
 * features carry less weight here precisely because PIE *can* shape them — this
 * detector is meant to measure the perception half.
 */
export const RULES: {
  name: keyof GridFeatures;
  weight: number;
  explain: string;
  penalty: (f: GridFeatures) => number;
}[] = [
  {
    name: 'rejected_visit_share',
    weight: 1.6,
    explain: 'the pointer never rested on a tile it did not pick (a person considers and rejects)',
    penalty: (f) => ramp(f.rejected_visit_share, 0.15, 0),
  },
  {
    name: 'order_disorder',
    weight: 1.4,
    explain: 'tiles were picked in ascending index order, the way a loop iterates',
    penalty: (f) => (f.selections >= 3 ? ramp(f.order_disorder, 0.12, 0) : 0),
  },
  {
    name: 'dwell_cv',
    weight: 1.0,
    explain: 'every tile got the same amount of looking at (a person lingers on the ambiguous ones)',
    penalty: (f) => ramp(f.dwell_cv, 0.35, 0.05),
  },
  {
    name: 'time_to_first_ms',
    weight: 0.8,
    explain: 'the first pick came before the grid could have been read',
    penalty: (f) => ramp(f.time_to_first_ms, 900, 150),
  },
  {
    name: 'verify_latency_ms',
    weight: 0.5,
    explain: 'verify was pressed instantly after the last pick, with no check-over',
    penalty: (f) => ramp(f.verify_latency_ms, 350, 60),
  },
];

export function scoreSelection(features: GridFeatures): {
  score: number;
  rules: GridState['rules'];
} {
  let total = 0;
  let wsum = 0;
  const rules: GridState['rules'] = [];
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

export function evaluate(features: GridFeatures | null, correct: boolean): GridState {
  if (!features) return { ...IDLE_STATE, correct };
  const { score, rules } = scoreSelection(features);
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
