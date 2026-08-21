/**
 * Phase 4 — Detector report (PIE §8.4).
 *
 * The primary output of a lab run is this document: which features the detector
 * separates and at what threshold. Not a pass/fail trophy (§0).
 *
 * Static HTML with inline SVG, no chart library — the plots are simple enough
 * that a dependency would be more code than the drawing.
 */

import type { CalibratedProfile, RawTrace, Sample } from '@pie/core';
import { analyze, trimToMovement, wilson } from '@pie/core';
import { type DiscriminatorResult, rocCurve } from './discriminator.js';
import { esc, importanceTable, pct, plot, REPORT_CSS, type Series } from './html.js';
import type { TrialResult, TrialSummary } from './runner.js';

export type ReportInput = {
  profile: CalibratedProfile;
  adapterName: string;
  targetUrl: string;
  trials: TrialResult[];
  summary: TrialSummary;
  negativeControl?: { trials: TrialResult[]; summary: TrialSummary };
  discriminator: DiscriminatorResult;
  negativeControlDiscriminator?: DiscriminatorResult;
  humanTraces: RawTrace[];
  syntheticGestures: Sample[][];
  generatedAt: string;
  notes?: string[];
};

// ---------------------------------------------------------------------------
// SVG plotting
// ---------------------------------------------------------------------------

function histogram(
  values: number[],
  bins: number,
  lo: number,
  hi: number,
): { edges: number[]; counts: number[] } {
  const counts = new Array<number>(bins).fill(0);
  const edges: number[] = [];
  const width = (hi - lo) / bins;
  for (let i = 0; i <= bins; i++) edges.push(lo + i * width);
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    let k = Math.floor((v - lo) / width);
    if (k < 0) k = 0;
    if (k >= bins) k = bins - 1;
    counts[k]++;
  }
  return { edges, counts };
}

function histogramSvg(
  groups: { values: number[]; cls: string; label: string }[],
  lo: number,
  hi: number,
  xLabel: string,
): string {
  const bins = 24;
  const series: Series[] = groups.map((g) => {
    const h = histogram(g.values, bins, lo, hi);
    const pts: { x: number; y: number }[] = [];
    // Step outline, normalised to a density so unequal group sizes compare.
    const total = Math.max(1, g.values.length);
    for (let i = 0; i < bins; i++) {
      pts.push({ x: h.edges[i], y: h.counts[i] / total });
      pts.push({ x: h.edges[i + 1], y: h.counts[i] / total });
    }
    return { points: pts, cls: g.cls };
  });
  return plot({ series, xLabel, yLabel: 'share of gestures', xRange: [lo, hi], height: 220 });
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

/** Overlay plots: human traces against synthetic gestures, on shared axes. */
function overlayPlots(human: RawTrace[], synthetic: Sample[][]): Record<string, string> {
  const N = 14;
  const humanK = human.slice(0, N).map((t) => analyze(trimToMovement(t.samples)));
  const synthK = synthetic.slice(0, N).map((s) => analyze(trimToMovement(s)));

  const pathSeries: Series[] = [];
  const vSeries: Series[] = [];
  const aSeries: Series[] = [];
  const kSeries: Series[] = [];

  const add = (ks: ReturnType<typeof analyze>[], cls: string) => {
    for (const k of ks) {
      const { lo, hi } = k.win;
      const x0 = k.xs[lo];
      const y0 = k.ys[lo];
      const path: { x: number; y: number }[] = [];
      const v: { x: number; y: number }[] = [];
      const a: { x: number; y: number }[] = [];
      const c: { x: number; y: number }[] = [];
      const dur = Math.max(1e-9, k.t[hi] - k.t[lo]);
      const arc = Math.max(1e-9, k.s[hi] - k.s[lo]);
      for (let i = lo; i <= hi; i++) {
        // Translated to a common origin; y flipped so the plot reads like the screen.
        path.push({ x: k.xs[i] - x0, y: -(k.ys[i] - y0) });
        const tf = (k.t[i] - k.t[lo]) / dur;
        v.push({ x: tf, y: k.v[i] });
        a.push({ x: tf, y: k.a[i] });
        if (!Number.isNaN(k.curvature[i])) {
          c.push({ x: (k.s[i] - k.s[lo]) / arc, y: k.curvature[i] });
        }
      }
      pathSeries.push({ points: path, cls });
      vSeries.push({ points: v, cls });
      aSeries.push({ points: a, cls });
      if (c.length > 2) kSeries.push({ points: c, cls });
    }
  };

  add(humanK, 'human');
  add(synthK, 'synth');

  return {
    path: plot({
      series: pathSeries,
      xLabel: 'x offset from start (px)',
      yLabel: 'y offset (px)',
      equalAspect: true,
      height: 260,
    }),
    velocity: plot({
      series: vSeries,
      xLabel: 'normalised time',
      yLabel: 'speed (px/s)',
      xRange: [0, 1],
    }),
    accel: plot({
      series: aSeries,
      xLabel: 'normalised time',
      yLabel: 'tangential accel (px/s²)',
      xRange: [0, 1],
    }),
    curvature: plot({
      series: kSeries,
      xLabel: 'normalised arc length',
      yLabel: 'curvature (1/px)',
      xRange: [0, 1],
    }),
  };
}

function verdictBlock(s: TrialSummary, title: string): string {
  const ci = (k: number) => {
    const w = wilson(k, s.total);
    return `${pct(s.total ? k / s.total : 0)} <span class="ci">[${pct(w.lo)}, ${pct(w.hi)}]</span>`;
  };
  return `<h3>${esc(title)}</h3>
  <table>
    <thead><tr><th>outcome</th><th class="num">count</th><th class="num">rate (95% Wilson CI)</th></tr></thead>
    <tbody>
      <tr><td>pass</td><td class="num">${s.pass}</td><td class="num">${ci(s.pass)}</td></tr>
      <tr><td>fail</td><td class="num">${s.fail}</td><td class="num">${ci(s.fail)}</td></tr>
      <tr><td>undetermined</td><td class="num">${s.undetermined}</td><td class="num">${ci(s.undetermined)}</td></tr>
      ${s.errors ? `<tr><td>errors</td><td class="num">${s.errors}</td><td class="num">—</td></tr>` : ''}
    </tbody>
  </table>`;
}

export function renderReport(input: ReportInput): string {
  const { profile, summary, discriminator: d } = input;
  const plots = overlayPlots(input.humanTraces, input.syntheticGestures);

  const synthetic = summary.scores;
  const ncScores = input.negativeControl?.summary.scores ?? [];
  const scoreLo = 0;
  const scoreHi = 1;

  const roc = rocCurve(d.gbt.oof, d.labels);
  const rocSvg = plot({
    series: [
      { points: roc.map((p) => ({ x: p.fpr, y: p.tpr })), cls: 'synth' },
      {
        points: [
          { x: 0, y: 0 },
          { x: 1, y: 1 },
        ],
        cls: 'chance',
      },
    ],
    xLabel: 'false positive rate',
    yLabel: 'true positive rate',
    xRange: [0, 1],
    yRange: [0, 1],
    height: 240,
  });

  // One row per delivered GESTURE, not per trial: a plan may contain several.
  const deliveryRows = input.trials
    .flatMap((t) => t.delivery.map((d) => ({ trial: t.index, d })))
    .slice(0, 14)
    .map(
      ({ trial, d }) => `<tr>
        <td class="num">${trial}</td>
        <td>${esc(d.label)}</td>
        <td class="num">${d.intended.duration_ms.toFixed(0)}</td>
        <td class="num">${d.delivered.duration_ms.toFixed(0)}</td>
        <td class="num ${d.duration_rel_error > 0.05 ? 'bad' : ''}">${pct(d.duration_rel_error)}</td>
        <td class="num">${d.intended.peak_velocity_px_s.toFixed(0)}</td>
        <td class="num">${d.delivered.peak_velocity_px_s.toFixed(0)}</td>
        <td class="num ${d.peak_velocity_rel_error > 0.1 ? 'bad' : ''}">${pct(d.peak_velocity_rel_error)}</td>
        <td class="num">${pct(d.sample_retention)}</td>
      </tr>`,
    )
    .join('');

  const isSynthetic = profile.metadata.source === 'synthetic-fixture';
  const ncAuc = input.negativeControlDiscriminator?.gbt.auc;
  const ncPassed = ncAuc !== undefined && ncAuc > 0.95;

  const residualRows = Object.entries(profile.calibration_residuals)
    .map(
      ([k, v]) =>
        `<tr><td>${esc(k)}</td><td class="num ${Math.abs(v) > 0.25 ? 'bad' : 'ok'}">${v.toFixed(3)}</td></tr>`,
    )
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PIE detector report — ${esc(input.adapterName)}</title>
<style>
${REPORT_CSS}</style>
</head>
<body><main>

<h1>Detector report</h1>
<p class="sub">
  ${esc(input.adapterName)} &middot; ${esc(input.targetUrl)} &middot; ${esc(input.generatedAt)}<br>
  profile <code>${esc(profile.metadata.profile_id)}</code>,
  ${profile.metadata.trace_count} traces, generator ${esc(profile.generator_version)}
</p>

${
  isSynthetic
    ? `<div class="banner">
    <strong>This profile was not fitted from a human.</strong>
    <code>metadata.source = "synthetic-fixture"</code> — the traces come from the
    sigma-lognormal stand-in in <code>src/capture/synthetic-human.ts</code>. Everything below
    measures the pipeline, not a person. Capture real gestures at <code>/capture</code> and
    re-fit before reading any of this as a statement about human motion.
  </div>`
    : ''
}

<div class="card">
  <h3>What this report is</h3>
  <p style="font-size:13px;margin:0">
    A measurement of which behavioural features this detector separates, and at what
    threshold &mdash; not a pass/fail trophy. An AUC of 0.5 means indistinguishable
    <em>to these features</em>, which is not the same as &ldquo;human&rdquo;.
  </p>
</div>

<h2>Negative control</h2>
${
  ncAuc === undefined
    ? `<div class="banner">Negative control was not run. Without it, nothing else in this report
        is trustworthy: a pipeline that cannot detect a straight constant-velocity line
        will happily report reassuring numbers for a broken generator (§8.5).</div>`
    : ncPassed
      ? `<div class="banner ok">
          <strong>Passed.</strong> A straight constant-velocity path scores AUC
          <strong>${ncAuc.toFixed(3)}</strong> against the human traces (must exceed 0.95).
          The measurement path can see an obvious robot, so its other numbers mean something.
        </div>`
      : `<div class="banner">
          <strong>FAILED.</strong> A straight constant-velocity path scores only AUC
          <strong>${ncAuc.toFixed(3)}</strong>, which is at or below the 0.95 floor.
          The lab cannot detect an obviously-robotic input, so every other number here
          is a falsely reassuring result from a broken pipeline (§8.5).
        </div>`
}
${
  input.negativeControl
    ? `<div class="card">${verdictBlock(input.negativeControl.summary, 'Negative-control trials against the live target')}</div>`
    : ''
}

<h2>Discriminator</h2>
<div class="card">
  <div class="kpi">
    <div><small>GBT ROC AUC</small><span class="big">${d.gbt.auc.toFixed(3)}</span>
      <span class="ci">&plusmn; ${d.gbt.aucSd.toFixed(3)}</span></div>
    <div><small>Logistic ROC AUC</small><span class="big">${d.logistic.auc.toFixed(3)}</span>
      <span class="ci">&plusmn; ${d.logistic.aucSd.toFixed(3)}</span></div>
    <div><small>Sample</small><span class="big">${d.nHuman}<span style="font-size:17px;font-weight:400">&thinsp;/&thinsp;</span>${d.nSynthetic}</span>
      <span class="ci">human / synthetic</span></div>
    <div><small>Folds</small><span class="big">${d.folds}</span><span class="ci">stratified CV</span></div>
  </div>
  <p style="font-size:13px;color:var(--muted);margin:18px 0 0">
    Error bars are the standard deviation of the per-fold AUC
    (${d.gbt.aucPerFold.map((a) => a.toFixed(3)).join(', ')}).
  </p>
</div>

<div class="grid2">
  <div class="card">
    <h3>ROC — gradient-boosted trees</h3>
    ${rocSvg}
  </div>
  <div class="card">
    <h3>Detector score distribution</h3>
    <div class="legend">
      <span><span class="swatch sw-synth"></span>PIE</span>
      ${ncScores.length ? '<span><span class="swatch sw-human"></span>negative control</span>' : ''}
    </div>
    ${
      synthetic.length
        ? histogramSvg(
            [
              { values: synthetic, cls: 'synth', label: 'PIE' },
              ...(ncScores.length ? [{ values: ncScores, cls: 'human', label: 'control' }] : []),
            ],
            scoreLo,
            scoreHi,
            'detector bot score',
          )
        : '<div class="empty">the adapter exposes no score</div>'
    }
  </div>
</div>

<h2>Which feature gives it away</h2>
<div class="card">
  <p style="font-size:13px;color:var(--muted)">
    Ranked by the AUC of each feature <em>on its own</em>. This is the actionable
    output: it is the same list a detector should be weighting.
  </p>
  ${importanceTable(d)}
</div>

<h2>Trials against the live target</h2>
<div class="card">${verdictBlock(summary, 'PIE gestures')}</div>

<h2>Delivery fidelity</h2>
<div class="card">
  <p style="font-size:13px;color:var(--muted)">
    Intended manifest versus what the page's own recorder observed, for every
    gesture in the plan. If these drift, the experiment is measuring the transport
    rather than the detector (§8.2). Tolerances: peak velocity 10%, duration 5%.
  </p>
  <div class="kpi" style="margin-bottom:18px">
    <div><small>Gestures per trial</small><span class="big">${summary.gesturesPerTrial.toFixed(1)}</span></div>
    <div><small>Within tolerance</small><span class="big ${summary.deliveryWithinTolerance === summary.deliveryChecked ? 'ok' : 'bad'}">${summary.deliveryWithinTolerance}/${summary.deliveryChecked}</span></div>
    <div><small>Median peak-v error</small><span class="big ${summary.medianPeakVelocityError > 0.1 ? 'bad' : 'ok'}">${pct(summary.medianPeakVelocityError)}</span></div>
    <div><small>Median duration error</small><span class="big ${summary.medianDurationError > 0.05 ? 'bad' : 'ok'}">${pct(summary.medianDurationError)}</span></div>
  </div>
  <table>
    <thead><tr>
      <th class="num">trial</th><th>gesture</th>
      <th class="num">dur sent</th><th class="num">dur seen</th><th class="num">Δ</th>
      <th class="num">peak sent</th><th class="num">peak seen</th><th class="num">Δ</th>
      <th class="num">samples kept</th>
    </tr></thead>
    <tbody>${deliveryRows || '<tr><td colspan="9" class="empty">no delivery data</td></tr>'}</tbody>
  </table>
</div>

<h2>Human versus synthetic, on shared axes</h2>
<div class="legend">
  <span><span class="swatch sw-human"></span>human (held-out)</span>
  <span><span class="swatch sw-synth"></span>PIE synthetic</span>
</div>
<div class="grid2">
  <div class="card"><h3>Path</h3>${plots.path}</div>
  <div class="card"><h3>Speed v(t)</h3>${plots.velocity}</div>
  <div class="card"><h3>Tangential acceleration a(t)</h3>${plots.accel}</div>
  <div class="card"><h3>Curvature &kappa;(s)</h3>${plots.curvature}</div>
</div>

<h2>Calibration</h2>
<div class="card">
  <p style="font-size:13px;color:var(--muted)">
    Round-trip residuals from Stage E, in units of each statistic's own sigma.
    §6.7 requires every one below 0.25.
  </p>
  <table>
    <thead><tr><th>fit target</th><th class="num">residual (&sigma;)</th></tr></thead>
    <tbody>${residualRows}</tbody>
  </table>
  <p style="font-size:13px;margin-top:14px">
    theta: ${Object.entries(profile.theta)
      .map(([k, v]) => `<code>${esc(k)}=${v.toFixed(3)}</code>`)
      .join(' &middot; ')}
    &nbsp;&middot;&nbsp; loss ${profile.loss.toFixed(4)}
  </p>
</div>

${
  input.notes?.length
    ? `<h2>Notes</h2><div class="card"><ul>${input.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></div>`
    : ''
}

<p class="foot">
  Generated by PIE. Targets must be systems you own or are explicitly authorised to
  test. Captured human motion is biometric data and stays in <code>data/raw/</code>,
  which is gitignored.
</p>

</main></body></html>`;
}
