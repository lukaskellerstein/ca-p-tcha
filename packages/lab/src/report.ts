/**
 * Phase 4 — Detector report (PIE §8.4).
 *
 * The primary output of a lab run is this document: which features the detector
 * separates and at what threshold. Not a pass/fail trophy (§0).
 *
 * Static HTML with inline SVG, no chart library — the plots are simple enough
 * that a dependency would be more code than the drawing.
 */

import { analyze, trimToMovement, wilson } from '@pie/core';
import type { CalibratedProfile, RawTrace, Sample } from '@pie/core';
import { rocCurve, type DiscriminatorResult } from './discriminator.js';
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

type Series = { points: { x: number; y: number }[]; cls: string };

type PlotOptions = {
  width?: number;
  height?: number;
  xLabel: string;
  yLabel: string;
  series: Series[];
  /** Force axis ranges instead of deriving them from the data. */
  xRange?: [number, number];
  yRange?: [number, number];
  /** Keep x and y at the same px-per-unit scale (for spatial paths). */
  equalAspect?: boolean;
};

function niceTicks(lo: number, hi: number, count = 5): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm >= 5 ? 10 : norm >= 2 ? 5 : norm >= 1 ? 2 : 1) * mag;
  const start = Math.ceil(lo / step) * step;
  const out: number[] = [];
  for (let v = start; v <= hi + step * 1e-9; v += step) out.push(v);
  return out;
}

function fmt(v: number): string {
  const a = Math.abs(v);
  if (a === 0) return '0';
  if (a >= 1000) return v.toFixed(0);
  if (a >= 10) return v.toFixed(0);
  if (a >= 1) return v.toFixed(1);
  if (a >= 0.01) return v.toFixed(3);
  return v.toExponential(1);
}

function plot(opts: PlotOptions): string {
  const w = opts.width ?? 520;
  const h = opts.height ?? 240;
  const pad = { l: 56, r: 12, t: 12, b: 38 };

  const all = opts.series.flatMap((s) => s.points);
  if (all.length === 0) return `<div class="empty">no data</div>`;

  let [x0, x1] = opts.xRange ?? [
    Math.min(...all.map((p) => p.x)),
    Math.max(...all.map((p) => p.x)),
  ];
  let [y0, y1] = opts.yRange ?? [
    Math.min(...all.map((p) => p.y)),
    Math.max(...all.map((p) => p.y)),
  ];
  if (x1 - x0 < 1e-9) x1 = x0 + 1;
  if (y1 - y0 < 1e-9) y1 = y0 + 1;

  const iw = w - pad.l - pad.r;
  const ih = h - pad.t - pad.b;

  if (opts.equalAspect) {
    // Match px-per-unit on both axes so a circle looks like a circle.
    const sx = iw / (x1 - x0);
    const sy = ih / (y1 - y0);
    const s = Math.min(sx, sy);
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    x0 = cx - iw / (2 * s);
    x1 = cx + iw / (2 * s);
    y0 = cy - ih / (2 * s);
    y1 = cy + ih / (2 * s);
  }

  const px = (v: number) => pad.l + ((v - x0) / (x1 - x0)) * iw;
  const py = (v: number) => pad.t + ih - ((v - y0) / (y1 - y0)) * ih;

  const xTicks = niceTicks(x0, x1)
    .map(
      (t) =>
        `<line class="grid" x1="${px(t).toFixed(1)}" y1="${pad.t}" x2="${px(t).toFixed(1)}" y2="${pad.t + ih}"/>` +
        `<text class="tick" x="${px(t).toFixed(1)}" y="${pad.t + ih + 15}" text-anchor="middle">${fmt(t)}</text>`,
    )
    .join('');
  const yTicks = niceTicks(y0, y1)
    .map(
      (t) =>
        `<line class="grid" x1="${pad.l}" y1="${py(t).toFixed(1)}" x2="${pad.l + iw}" y2="${py(t).toFixed(1)}"/>` +
        `<text class="tick" x="${pad.l - 7}" y="${(py(t) + 3.5).toFixed(1)}" text-anchor="end">${fmt(t)}</text>`,
    )
    .join('');

  const paths = opts.series
    .map((s) => {
      if (s.points.length === 0) return '';
      const d = s.points
        .map((p, i) => `${i === 0 ? 'M' : 'L'}${px(p.x).toFixed(1)} ${py(p.y).toFixed(1)}`)
        .join('');
      return `<path class="${s.cls}" d="${d}"/>`;
    })
    .join('');

  return `<svg viewBox="0 0 ${w} ${h}" width="100%" preserveAspectRatio="xMidYMid meet" role="img">
  <g>${yTicks}${xTicks}</g>
  <line class="axis" x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${pad.t + ih}"/>
  <line class="axis" x1="${pad.l}" y1="${pad.t + ih}" x2="${pad.l + iw}" y2="${pad.t + ih}"/>
  <g class="lines">${paths}</g>
  <text class="axlabel" x="${pad.l + iw / 2}" y="${h - 4}" text-anchor="middle">${esc(opts.xLabel)}</text>
  <text class="axlabel" transform="translate(13 ${pad.t + ih / 2}) rotate(-90)" text-anchor="middle">${esc(opts.yLabel)}</text>
</svg>`;
}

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

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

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

function importanceTable(d: DiscriminatorResult): string {
  const rows = d.importances
    .slice(0, 14)
    .map((f) => {
      const bar = Math.round(Math.min(1, (f.soloAuc - 0.5) * 2 * 100));
      return `<tr>
        <td>${esc(f.feature)}</td>
        <td class="num">${f.soloAuc.toFixed(3)}</td>
        <td class="barcell"><span class="bar" style="width:${bar}%"></span></td>
        <td class="num">${f.gbt.toFixed(3)}</td>
        <td class="num">${f.logistic.toFixed(2)}</td>
      </tr>`;
    })
    .join('');
  return `<table>
    <thead><tr>
      <th>feature</th><th class="num">solo AUC</th><th>separation</th>
      <th class="num">GBT gain</th><th class="num">|logit coef|</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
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
  :root{
    color-scheme: light dark;
    --bg:#f6f7f9; --fg:#14161a; --muted:#5c6470; --card:#fff; --line:#d8dce3;
    --human:#2d5bd7; --synth:#c2410c; --ok:#1a7f4b; --bad:#b3261e; --grid:#e6e9ee;
  }
  @media (prefers-color-scheme: dark){
    :root{
      --bg:#101317; --fg:#e8eaed; --muted:#9aa3af; --card:#191d23; --line:#2b313a;
      --human:#7aa2ff; --synth:#fb923c; --ok:#4ade80; --bad:#f87171; --grid:#232932;
    }
  }
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--fg);
    font:15px/1.6 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;
    display:flex;justify-content:center;padding:40px 20px}
  main{width:100%;max-width:900px}
  h1{font-size:22px;margin:0 0 4px;letter-spacing:-0.015em}
  h2{font-size:17px;margin:34px 0 10px;letter-spacing:-0.01em}
  h3{font-size:14px;margin:20px 0 8px;color:var(--muted);font-weight:600;
     text-transform:uppercase;letter-spacing:0.04em}
  p{margin:0 0 12px}
  .sub{color:var(--muted);font-size:13px;margin-bottom:20px}
  .card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:22px;margin-bottom:16px}
  .banner{border-left:3px solid var(--bad);padding:12px 16px;border-radius:8px;
    background:color-mix(in srgb, var(--bad) 8%, transparent);margin-bottom:16px;font-size:13px}
  .banner.ok{border-left-color:var(--ok);background:color-mix(in srgb, var(--ok) 8%, transparent)}
  table{width:100%;border-collapse:collapse;font-size:13px}
  th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line)}
  th{color:var(--muted);font-weight:500}
  .num{text-align:right;font-variant-numeric:tabular-nums;
    font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
  .ci{color:var(--muted);font-weight:400}
  .ok{color:var(--ok)} .bad{color:var(--bad);font-weight:600}
  .grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:16px}
  .legend{display:flex;gap:16px;font-size:12px;color:var(--muted);margin:2px 0 10px}
  .swatch{display:inline-block;width:18px;height:2.5px;vertical-align:middle;margin-right:6px}
  .sw-human{background:var(--human)} .sw-synth{background:var(--synth)}
  svg{display:block;overflow:visible}
  .grid{stroke:var(--grid);stroke-width:1}
  .axis{stroke:var(--line);stroke-width:1}
  .tick,.axlabel{fill:var(--muted);font-size:10px;font-family:ui-sans-serif,system-ui,sans-serif}
  .axlabel{font-size:11px}
  .lines path{fill:none;stroke-width:1.15;vector-effect:non-scaling-stroke}
  path.human{stroke:var(--human);opacity:.55}
  path.synth{stroke:var(--synth);opacity:.55}
  path.chance{stroke:var(--muted);stroke-dasharray:4 4;opacity:.6}
  .barcell{width:34%}
  .bar{display:block;height:8px;border-radius:4px;background:var(--synth);opacity:.75}
  .big{font-size:30px;font-weight:650;letter-spacing:-0.02em;font-variant-numeric:tabular-nums}
  .kpi{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:18px}
  .kpi div small{display:block;color:var(--muted);font-size:12px;font-weight:400;
    text-transform:uppercase;letter-spacing:0.04em;margin-bottom:2px}
  .kpi .ci{display:block;font-size:12px;line-height:1.3}
  code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
  .empty{color:var(--muted);font-size:13px;padding:20px;text-align:center}
  ul{margin:0 0 12px;padding-left:20px} li{margin-bottom:6px}
  .foot{color:var(--muted);font-size:12px;margin-top:30px}
</style>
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
