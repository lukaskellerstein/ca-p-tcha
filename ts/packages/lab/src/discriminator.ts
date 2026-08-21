/**
 * Phase 4 — Discriminator (PIE §8.3).
 *
 * The honest measure of "human-like" is not a person looking at a plot. Train a
 * classifier on the feature vector and read the ROC AUC:
 *
 *   0.5  indistinguishable TO THAT FEATURE SET
 *   1.0  trivially separable
 *
 * The actionable output is not the AUC, it is the per-feature importance: it
 * names the statistic that gives the generator away, which is the same list a
 * detector should be weighting.
 *
 * Both models are implemented here rather than pulled in, so the whole
 * measurement path stays inspectable — an AUC from a black box is a number you
 * cannot argue with.
 */

import { Rng, analyze, mean, percentile, stddev } from '@pie/core';
import type { Sample } from '@pie/core';
// ---------------------------------------------------------------------------
// Features
// ---------------------------------------------------------------------------

export const FEATURE_NAMES = [
  'duration_ms',
  'path_length_px',
  'path_efficiency',
  'peak_velocity_px_s',
  'time_to_peak_frac',
  'velocity_mean',
  'velocity_sd',
  'velocity_p50',
  'velocity_p95',
  'velocity_cv',
  'accel_p05',
  'accel_p95',
  'jerk_sd',
  'curvature_mean',
  'curvature_p95',
  'submovement_count',
  'pause_count',
  'overshoot_frac_chord',
  'active_fraction',
  'tremor_px_sigma',
  'tremor_hz',
  'tremor_found',
  'sample_interval_mu',
  'sample_interval_sd',
  'sample_interval_cv',
  'subpixel_fraction',
  'sample_count',
] as const;

export type FeatureName = (typeof FEATURE_NAMES)[number];

/** Analyse one gesture and flatten it into the discriminator's feature vector. */
export function featureVector(samples: readonly Sample[]): number[] {
  const k = analyze(samples);
  const s = k.scalars;

  const vs: number[] = [];
  const as: number[] = [];
  const js: number[] = [];
  const cs: number[] = [];
  for (let i = k.win.lo; i <= k.win.hi; i++) {
    if (k.active[i] !== 1) continue;
    vs.push(k.v[i]);
    as.push(k.a[i]);
    js.push(k.jerk[i]);
    if (!Number.isNaN(k.curvature[i])) cs.push(k.curvature[i]);
  }

  const vMean = vs.length ? mean(vs) : 0;
  const vSd = vs.length ? stddev(vs) : 0;
  const iv = s.sample_interval_ms;

  const row: Record<FeatureName, number> = {
    duration_ms: s.duration_ms,
    path_length_px: s.path_length_px,
    path_efficiency: s.path_efficiency,
    peak_velocity_px_s: s.peak_velocity_px_s,
    time_to_peak_frac: s.time_to_peak_frac,
    velocity_mean: vMean,
    velocity_sd: vSd,
    velocity_p50: vs.length ? percentile(vs, 0.5) : 0,
    velocity_p95: vs.length ? percentile(vs, 0.95) : 0,
    velocity_cv: vMean > 0 ? vSd / vMean : 0,
    accel_p05: as.length ? percentile(as, 0.05) : 0,
    accel_p95: as.length ? percentile(as, 0.95) : 0,
    jerk_sd: js.length ? stddev(js) : 0,
    curvature_mean: s.curvature_abs_mean,
    curvature_p95: s.curvature_abs_p95,
    submovement_count: s.submovement_count,
    pause_count: s.pause_count,
    overshoot_frac_chord: s.overshoot_frac_chord,
    active_fraction: s.active_fraction,
    tremor_px_sigma: s.tremor_px_sigma,
    // A null tremor frequency is "no narrowband peak found", which is itself
    // informative — so it is carried as an explicit indicator rather than
    // silently imputed to something that looks like a measurement.
    tremor_hz: s.tremor_hz ?? 0,
    tremor_found: s.tremor_hz === null ? 0 : 1,
    sample_interval_mu: Number.isFinite(iv.mu) ? iv.mu : 0,
    sample_interval_sd: Number.isFinite(iv.sigma) ? iv.sigma : 0,
    sample_interval_cv: Number.isFinite(iv.sigma) && iv.mu > 0 ? iv.sigma / iv.mu : 0,
    subpixel_fraction: s.subpixel_fraction,
    sample_count: s.raw_sample_count,
  };

  return FEATURE_NAMES.map((n) => {
    const v = row[n];
    return Number.isFinite(v) ? v : 0;
  });
}

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

/**
 * ROC AUC by the rank formula (equivalent to the Mann-Whitney U statistic),
 * with tied scores sharing an averaged rank.
 */
export function rocAuc(scores: readonly number[], labels: readonly number[]): number {
  const n = scores.length;
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => scores[a] - scores[b]);
  const ranks = new Float64Array(n);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && scores[idx[j + 1]] === scores[idx[i]]) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[idx[k]] = avg;
    i = j + 1;
  }
  let sumPos = 0;
  let nPos = 0;
  for (let k = 0; k < n; k++) {
    if (labels[k] === 1) {
      sumPos += ranks[k];
      nPos++;
    }
  }
  const nNeg = n - nPos;
  if (nPos === 0 || nNeg === 0) return 0.5;
  return (sumPos - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
}

/** ROC curve points, for the report's plot. */
export function rocCurve(
  scores: readonly number[],
  labels: readonly number[],
): { fpr: number; tpr: number }[] {
  const order = Array.from({ length: scores.length }, (_, i) => i).sort(
    (a, b) => scores[b] - scores[a],
  );
  const nPos = labels.filter((l) => l === 1).length;
  const nNeg = labels.length - nPos;
  const pts: { fpr: number; tpr: number }[] = [{ fpr: 0, tpr: 0 }];
  let tp = 0;
  let fp = 0;
  for (const i of order) {
    if (labels[i] === 1) tp++;
    else fp++;
    pts.push({ fpr: nNeg ? fp / nNeg : 0, tpr: nPos ? tp / nPos : 0 });
  }
  return pts;
}

// ---------------------------------------------------------------------------
// Logistic regression
// ---------------------------------------------------------------------------

type Standardizer = { mu: number[]; sd: number[] };

function fitStandardizer(x: number[][]): Standardizer {
  const d = x[0].length;
  const mu: number[] = [];
  const sd: number[] = [];
  for (let j = 0; j < d; j++) {
    const col = x.map((r) => r[j]);
    mu.push(mean(col));
    const s = stddev(col);
    sd.push(s > 1e-12 ? s : 1);
  }
  return { mu, sd };
}

function applyStandardizer(x: number[][], st: Standardizer): number[][] {
  return x.map((r) => r.map((v, j) => (v - st.mu[j]) / st.sd[j]));
}

export type LogisticModel = { w: number[]; b: number; standardizer: Standardizer };

/** L2-regularised logistic regression by full-batch gradient descent. */
export function fitLogistic(
  xRaw: number[][],
  y: number[],
  opts: { epochs?: number; lr?: number; l2?: number } = {},
): LogisticModel {
  const epochs = opts.epochs ?? 400;
  const lr = opts.lr ?? 0.3;
  const l2 = opts.l2 ?? 1e-3;

  const st = fitStandardizer(xRaw);
  const x = applyStandardizer(xRaw, st);
  const n = x.length;
  const d = x[0].length;
  const w = new Array<number>(d).fill(0);
  let b = 0;

  for (let e = 0; e < epochs; e++) {
    const gw = new Array<number>(d).fill(0);
    let gb = 0;
    for (let i = 0; i < n; i++) {
      let z = b;
      for (let j = 0; j < d; j++) z += w[j] * x[i][j];
      const p = 1 / (1 + Math.exp(-z));
      const err = p - y[i];
      for (let j = 0; j < d; j++) gw[j] += err * x[i][j];
      gb += err;
    }
    for (let j = 0; j < d; j++) w[j] -= lr * (gw[j] / n + l2 * w[j]);
    b -= lr * (gb / n);
  }
  return { w, b, standardizer: st };
}

export function predictLogistic(model: LogisticModel, xRaw: number[][]): number[] {
  const x = applyStandardizer(xRaw, model.standardizer);
  return x.map((r) => {
    let z = model.b;
    for (let j = 0; j < r.length; j++) z += model.w[j] * r[j];
    return 1 / (1 + Math.exp(-z));
  });
}

// ---------------------------------------------------------------------------
// Gradient-boosted trees (histogram-based, logistic loss)
// ---------------------------------------------------------------------------

type TreeNode =
  | { leaf: true; value: number }
  | { leaf: false; feature: number; bin: number; left: TreeNode; right: TreeNode };

export type GbtModel = {
  base: number;
  trees: TreeNode[];
  lr: number;
  edges: number[][];
  /** Total squared-error gain attributed to each feature. */
  gain: number[];
};

const N_BINS = 16;

/** Quantile bin edges per feature, computed once on the training fold. */
function binEdges(x: number[][], nBins: number): number[][] {
  const d = x[0].length;
  const edges: number[][] = [];
  for (let j = 0; j < d; j++) {
    const col = x.map((r) => r[j]).sort((a, b) => a - b);
    const e: number[] = [];
    for (let b = 1; b < nBins; b++) e.push(percentile(col, b / nBins));
    edges.push(e);
  }
  return edges;
}

function binize(x: number[][], edges: number[][]): Uint8Array[] {
  return x.map((r) => {
    const out = new Uint8Array(r.length);
    for (let j = 0; j < r.length; j++) {
      let b = 0;
      while (b < edges[j].length && r[j] > edges[j][b]) b++;
      out[j] = b;
    }
    return out;
  });
}

/**
 * Fit one depth-limited regression tree to the gradients, splitting on
 * pre-binned features so each node costs O(n * d) rather than O(n * d * log n).
 */
function fitTree(
  binned: Uint8Array[],
  grad: Float64Array,
  hess: Float64Array,
  indices: number[],
  depth: number,
  minLeaf: number,
  lambda: number,
  gainOut: number[],
): TreeNode {
  const leafValue = (): number => {
    let g = 0;
    let h = 0;
    for (const i of indices) {
      g += grad[i];
      h += hess[i];
    }
    return g / (h + lambda);
  };

  if (depth === 0 || indices.length < 2 * minLeaf) return { leaf: true, value: leafValue() };

  const d = binned[0].length;
  let gTotal = 0;
  let hTotal = 0;
  for (const i of indices) {
    gTotal += grad[i];
    hTotal += hess[i];
  }
  const parentScore = (gTotal * gTotal) / (hTotal + lambda);

  let best = { gain: 0, feature: -1, bin: -1 };
  const gHist = new Float64Array(N_BINS);
  const hHist = new Float64Array(N_BINS);
  const cHist = new Int32Array(N_BINS);

  for (let j = 0; j < d; j++) {
    gHist.fill(0);
    hHist.fill(0);
    cHist.fill(0);
    for (const i of indices) {
      const b = binned[i][j];
      gHist[b] += grad[i];
      hHist[b] += hess[i];
      cHist[b]++;
    }
    let gl = 0;
    let hl = 0;
    let cl = 0;
    for (let b = 0; b < N_BINS - 1; b++) {
      gl += gHist[b];
      hl += hHist[b];
      cl += cHist[b];
      const cr = indices.length - cl;
      if (cl < minLeaf || cr < minLeaf) continue;
      const gr = gTotal - gl;
      const hr = hTotal - hl;
      const gain =
        (gl * gl) / (hl + lambda) + (gr * gr) / (hr + lambda) - parentScore;
      if (gain > best.gain) best = { gain, feature: j, bin: b };
    }
  }

  if (best.feature < 0) return { leaf: true, value: leafValue() };

  gainOut[best.feature] += best.gain;
  const left: number[] = [];
  const right: number[] = [];
  for (const i of indices) {
    if (binned[i][best.feature] <= best.bin) left.push(i);
    else right.push(i);
  }
  return {
    leaf: false,
    feature: best.feature,
    bin: best.bin,
    left: fitTree(binned, grad, hess, left, depth - 1, minLeaf, lambda, gainOut),
    right: fitTree(binned, grad, hess, right, depth - 1, minLeaf, lambda, gainOut),
  };
}

function evalTree(node: TreeNode, row: Uint8Array): number {
  let n = node;
  while (!n.leaf) n = row[n.feature] <= n.bin ? n.left : n.right;
  return n.value;
}

export function fitGbt(
  x: number[][],
  y: number[],
  opts: { trees?: number; depth?: number; lr?: number; minLeaf?: number; lambda?: number } = {},
): GbtModel {
  const nTrees = opts.trees ?? 120;
  const depth = opts.depth ?? 3;
  const lr = opts.lr ?? 0.1;
  const minLeaf = opts.minLeaf ?? 5;
  const lambda = opts.lambda ?? 1;

  const edges = binEdges(x, N_BINS);
  const binned = binize(x, edges);
  const n = x.length;
  const d = x[0].length;

  const posRate = Math.min(0.999, Math.max(0.001, mean(y)));
  const base = Math.log(posRate / (1 - posRate));
  const f = new Float64Array(n).fill(base);
  const grad = new Float64Array(n);
  const hess = new Float64Array(n);
  const gain = new Array<number>(d).fill(0);
  const trees: TreeNode[] = [];
  const all = Array.from({ length: n }, (_, i) => i);

  for (let t = 0; t < nTrees; t++) {
    for (let i = 0; i < n; i++) {
      const p = 1 / (1 + Math.exp(-f[i]));
      grad[i] = y[i] - p; // negative gradient of the logistic loss
      hess[i] = Math.max(1e-6, p * (1 - p));
    }
    const tree = fitTree(binned, grad, hess, all, depth, minLeaf, lambda, gain);
    trees.push(tree);
    for (let i = 0; i < n; i++) f[i] += lr * evalTree(tree, binned[i]);
  }

  return { base, trees, lr, edges, gain };
}

export function predictGbt(model: GbtModel, x: number[][]): number[] {
  const binned = binize(x, model.edges);
  return binned.map((row) => {
    let f = model.base;
    for (const t of model.trees) f += model.lr * evalTree(t, row);
    return 1 / (1 + Math.exp(-f));
  });
}

// ---------------------------------------------------------------------------
// Cross-validated evaluation
// ---------------------------------------------------------------------------

export type FeatureImportance = {
  feature: FeatureName;
  /** |standardised logistic coefficient|, averaged over folds. */
  logistic: number;
  /** Share of total GBT split gain, averaged over folds. */
  gbt: number;
  /**
   * AUC of this feature ALONE. The most directly actionable number in the
   * report: it says how far this single statistic gets a detector.
   */
  soloAuc: number;
};

export type ModelResult = {
  aucPerFold: number[];
  auc: number;
  aucSd: number;
  /** Out-of-fold predictions, aligned with the input rows. */
  oof: number[];
};

export type DiscriminatorResult = {
  n: number;
  nHuman: number;
  nSynthetic: number;
  folds: number;
  logistic: ModelResult;
  gbt: ModelResult;
  importances: FeatureImportance[];
  labels: number[];
};

/** Stratified fold assignment from a seeded shuffle. */
function stratifiedFolds(y: number[], k: number, rng: Rng): number[] {
  const byClass = new Map<number, number[]>();
  y.forEach((label, i) => {
    const arr = byClass.get(label) ?? [];
    arr.push(i);
    byClass.set(label, arr);
  });
  const fold = new Array<number>(y.length).fill(0);
  for (const idx of byClass.values()) {
    // Fisher-Yates with the seeded stream.
    for (let i = idx.length - 1; i > 0; i--) {
      const j = rng.int(0, i);
      [idx[i], idx[j]] = [idx[j], idx[i]];
    }
    idx.forEach((sampleIdx, position) => {
      fold[sampleIdx] = position % k;
    });
  }
  return fold;
}

/**
 * Train and evaluate both models with stratified k-fold CV.
 *
 * @param human      feature rows from held-out human traces (label 0)
 * @param synthetic  feature rows from generated gestures (label 1)
 */
export function runDiscriminator(
  human: number[][],
  synthetic: number[][],
  opts: { folds?: number; seed?: string } = {},
): DiscriminatorResult {
  const folds = opts.folds ?? 5;
  const x = [...human, ...synthetic];
  const y = [...human.map(() => 0), ...synthetic.map(() => 1)];
  if (human.length < folds || synthetic.length < folds) {
    throw new Error(
      `runDiscriminator: need at least ${folds} of each class, got ${human.length} human / ${synthetic.length} synthetic`,
    );
  }

  const rng = new Rng(opts.seed ?? '5eed5eed5eed5eed5eed5eed5eed5eed');
  const fold = stratifiedFolds(y, folds, rng);

  const oofLog = new Array<number>(x.length).fill(0);
  const oofGbt = new Array<number>(x.length).fill(0);
  const aucLog: number[] = [];
  const aucGbt: number[] = [];
  const coefAcc = new Array<number>(FEATURE_NAMES.length).fill(0);
  const gainAcc = new Array<number>(FEATURE_NAMES.length).fill(0);

  for (let f = 0; f < folds; f++) {
    const trIdx: number[] = [];
    const teIdx: number[] = [];
    for (let i = 0; i < x.length; i++) (fold[i] === f ? teIdx : trIdx).push(i);

    const xTr = trIdx.map((i) => x[i]);
    const yTr = trIdx.map((i) => y[i]);
    const xTe = teIdx.map((i) => x[i]);
    const yTe = teIdx.map((i) => y[i]);

    const lm = fitLogistic(xTr, yTr);
    const pLog = predictLogistic(lm, xTe);
    teIdx.forEach((i, k) => (oofLog[i] = pLog[k]));
    aucLog.push(rocAuc(pLog, yTe));
    lm.w.forEach((w, j) => (coefAcc[j] += Math.abs(w) / folds));

    const gm = fitGbt(xTr, yTr);
    const pGbt = predictGbt(gm, xTe);
    teIdx.forEach((i, k) => (oofGbt[i] = pGbt[k]));
    aucGbt.push(rocAuc(pGbt, yTe));
    const gainTotal = gm.gain.reduce((a, b) => a + b, 0) || 1;
    gm.gain.forEach((g, j) => (gainAcc[j] += g / gainTotal / folds));
  }

  // Single-feature AUC, folded so that a feature which separates in either
  // direction reports above 0.5.
  const importances: FeatureImportance[] = FEATURE_NAMES.map((name, j) => {
    const solo = rocAuc(
      x.map((r) => r[j]),
      y,
    );
    return {
      feature: name,
      logistic: coefAcc[j],
      gbt: gainAcc[j],
      soloAuc: Math.max(solo, 1 - solo),
    };
  }).sort((a, b) => b.soloAuc - a.soloAuc);

  return {
    n: x.length,
    nHuman: human.length,
    nSynthetic: synthetic.length,
    folds,
    logistic: { aucPerFold: aucLog, auc: mean(aucLog), aucSd: stddev(aucLog), oof: oofLog },
    gbt: { aucPerFold: aucGbt, auc: mean(aucGbt), aucSd: stddev(aucGbt), oof: oofGbt },
    importances,
    labels: y,
  };
}
