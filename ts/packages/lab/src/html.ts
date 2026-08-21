/**
 * Shared report chrome (§8.4).
 *
 * The Experiment 01 detector report and the Experiment 02 agent report are
 * different documents about the same run, so they share their stylesheet and
 * their small formatting helpers rather than drifting into two house styles.
 */

import type { DiscriminatorResult } from './discriminator.js';

export function esc(s: string): string {
  return s.replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!,
  );
}

export function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

/**
 * Per-feature separation, which is the actionable half of a discriminator run.
 *
 * The AUC says a detector *could* tell the two apart; this says which statistic
 * did the telling, and that is what a CAPTCHA designer can act on.
 */
export function importanceTable(d: DiscriminatorResult): string {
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

export type Series = { points: { x: number; y: number }[]; cls: string };

export type PlotOptions = {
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

export function niceTicks(lo: number, hi: number, count = 5): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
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

export function plot(opts: PlotOptions): string {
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

/** The stylesheet both reports render into. */
export const REPORT_CSS = `  :root{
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
`;
