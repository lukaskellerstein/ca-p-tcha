/**
 * Plot layout maths — scales, ticks and path geometry, with no rendering.
 *
 * Shared because there are four consumers that must agree: the lab's static
 * HTML report (which emits SVG strings from Node) and three React apps (which
 * emit SVG elements). Reimplementing "where does the tick go" per consumer is
 * how two plots of the same data end up with different axes.
 *
 * Framework-agnostic and dependency-free: it returns numbers and `d` strings.
 */

export type PlotPoint = { x: number; y: number };

export type PlotSeries = {
  /** Caller's identifier — a CSS class, a colour token, whatever it needs. */
  key: string;
  points: readonly PlotPoint[];
};

export type PlotSpec = {
  width?: number;
  height?: number;
  padding?: { l?: number; r?: number; t?: number; b?: number };
  /** Force axis ranges instead of deriving them from the data. */
  xRange?: [number, number];
  yRange?: [number, number];
  /** Equal px-per-unit on both axes, so a circle looks like a circle. */
  equalAspect?: boolean;
  tickCount?: number;
};

export type Tick = { value: number; pos: number; label: string };

export type PlotLayout = {
  width: number;
  height: number;
  inner: { x: number; y: number; w: number; h: number };
  xRange: [number, number];
  yRange: [number, number];
  xScale(value: number): number;
  yScale(value: number): number;
  xTicks: Tick[];
  yTicks: Tick[];
  /** One SVG path `d` string per input series, in the same order. */
  paths: { key: string; d: string }[];
  empty: boolean;
};

const DEFAULT_PADDING = { l: 56, r: 12, t: 12, b: 38 };

/** Tick positions on a "nice" 1/2/5 x 10^n grid covering [lo, hi]. */
export function niceTicks(lo: number, hi: number, count = 5): number[] {
  if (!(hi > lo) || !Number.isFinite(lo) || !Number.isFinite(hi)) return [lo];
  const raw = (hi - lo) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm >= 5 ? 10 : norm >= 2 ? 5 : norm >= 1 ? 2 : 1) * mag;
  const start = Math.ceil(lo / step) * step;
  const out: number[] = [];
  for (let v = start; v <= hi + step * 1e-9; v += step) out.push(v);
  return out;
}

/** Compact tick label: enough digits to distinguish, never more. */
export function formatTick(v: number): string {
  const a = Math.abs(v);
  if (a === 0) return '0';
  if (a >= 10) return v.toFixed(0);
  if (a >= 1) return v.toFixed(1);
  if (a >= 0.01) return v.toFixed(3);
  return v.toExponential(1);
}

export function layoutPlot(series: readonly PlotSeries[], spec: PlotSpec = {}): PlotLayout {
  const width = spec.width ?? 520;
  const height = spec.height ?? 240;
  const pad = { ...DEFAULT_PADDING, ...spec.padding };

  const all = series.flatMap((s) => s.points).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));

  const iw = width - pad.l - pad.r;
  const ih = height - pad.t - pad.b;

  if (all.length === 0) {
    const noop = () => 0;
    return {
      width,
      height,
      inner: { x: pad.l, y: pad.t, w: iw, h: ih },
      xRange: [0, 1],
      yRange: [0, 1],
      xScale: noop,
      yScale: noop,
      xTicks: [],
      yTicks: [],
      paths: series.map((s) => ({ key: s.key, d: '' })),
      empty: true,
    };
  }

  let [x0, x1] = spec.xRange ?? [
    Math.min(...all.map((p) => p.x)),
    Math.max(...all.map((p) => p.x)),
  ];
  let [y0, y1] = spec.yRange ?? [
    Math.min(...all.map((p) => p.y)),
    Math.max(...all.map((p) => p.y)),
  ];
  if (x1 - x0 < 1e-9) x1 = x0 + 1;
  if (y1 - y0 < 1e-9) y1 = y0 + 1;

  if (spec.equalAspect) {
    const s = Math.min(iw / (x1 - x0), ih / (y1 - y0));
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    x0 = cx - iw / (2 * s);
    x1 = cx + iw / (2 * s);
    y0 = cy - ih / (2 * s);
    y1 = cy + ih / (2 * s);
  }

  const xScale = (v: number) => pad.l + ((v - x0) / (x1 - x0)) * iw;
  // SVG y grows downward; the plot's does not.
  const yScale = (v: number) => pad.t + ih - ((v - y0) / (y1 - y0)) * ih;

  const mkTicks = (values: number[], scale: (v: number) => number): Tick[] =>
    values.map((value) => ({ value, pos: scale(value), label: formatTick(value) }));

  const paths = series.map((s) => {
    let d = '';
    let pen = false;
    for (const p of s.points) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
        // A gap in the data is a gap in the line, not a straight leap across it.
        pen = false;
        continue;
      }
      d += `${pen ? 'L' : 'M'}${xScale(p.x).toFixed(1)} ${yScale(p.y).toFixed(1)}`;
      pen = true;
    }
    return { key: s.key, d };
  });

  return {
    width,
    height,
    inner: { x: pad.l, y: pad.t, w: iw, h: ih },
    xRange: [x0, x1],
    yRange: [y0, y1],
    xScale,
    yScale,
    xTicks: mkTicks(niceTicks(x0, x1, spec.tickCount), xScale),
    yTicks: mkTicks(niceTicks(y0, y1, spec.tickCount), yScale),
    paths,
    empty: false,
  };
}

/**
 * Bin values into a step outline suitable for plotting as a density.
 * Normalised by group size so unequal populations compare honestly.
 */
export function densitySteps(
  values: readonly number[],
  bins: number,
  lo: number,
  hi: number,
): PlotPoint[] {
  const counts = new Array<number>(bins).fill(0);
  const width = (hi - lo) / bins;
  if (!(width > 0)) return [];
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    let k = Math.floor((v - lo) / width);
    if (k < 0) k = 0;
    if (k >= bins) k = bins - 1;
    counts[k]++;
  }
  const total = Math.max(1, values.length);
  const pts: PlotPoint[] = [];
  for (let i = 0; i < bins; i++) {
    pts.push({ x: lo + i * width, y: counts[i] / total });
    pts.push({ x: lo + (i + 1) * width, y: counts[i] / total });
  }
  return pts;
}
