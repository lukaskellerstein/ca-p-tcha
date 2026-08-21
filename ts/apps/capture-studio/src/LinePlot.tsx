import { layoutPlot, type PlotSeries, type PlotSpec } from '@pie/core';

export type LinePlotProps = PlotSpec & {
  series: readonly PlotSeries[];
  xLabel: string;
  yLabel: string;
};

/**
 * SVG line plot.
 *
 * Deliberately thin: every scale, tick and path string comes from
 * `layoutPlot` in @pie/core, which the lab's static HTML report uses too. This
 * component only turns those numbers into JSX, so a plot here and the same plot
 * in the report cannot disagree about where the axes go.
 *
 * Styling comes from `svg.plot` in @pie/core/theme.css.
 */
export function LinePlot({ series, xLabel, yLabel, ...spec }: LinePlotProps): JSX.Element {
  const l = layoutPlot(series, spec);
  if (l.empty) return <p className="note">no data</p>;

  return (
    <svg className="plot" viewBox={`0 0 ${l.width} ${l.height}`} preserveAspectRatio="xMidYMid meet" role="img">
      <g>
        {l.xTicks.map((t) => (
          <line key={`x${t.value}`} className="grid" x1={t.pos} y1={l.inner.y} x2={t.pos} y2={l.inner.y + l.inner.h} />
        ))}
        {l.yTicks.map((t) => (
          <line key={`y${t.value}`} className="grid" x1={l.inner.x} y1={t.pos} x2={l.inner.x + l.inner.w} y2={t.pos} />
        ))}
      </g>
      <line className="axis" x1={l.inner.x} y1={l.inner.y} x2={l.inner.x} y2={l.inner.y + l.inner.h} />
      <line
        className="axis"
        x1={l.inner.x}
        y1={l.inner.y + l.inner.h}
        x2={l.inner.x + l.inner.w}
        y2={l.inner.y + l.inner.h}
      />
      {l.xTicks.map((t) => (
        <text key={`xt${t.value}`} className="tick" x={t.pos} y={l.inner.y + l.inner.h + 15} textAnchor="middle">
          {t.label}
        </text>
      ))}
      {l.yTicks.map((t) => (
        <text key={`yt${t.value}`} className="tick" x={l.inner.x - 7} y={t.pos + 3.5} textAnchor="end">
          {t.label}
        </text>
      ))}
      <g>
        {l.paths.map((p, i) => (
          <path key={i} className={p.key} d={p.d} />
        ))}
      </g>
      <text className="axlabel" x={l.inner.x + l.inner.w / 2} y={l.height - 4} textAnchor="middle">
        {xLabel}
      </text>
      <text
        className="axlabel"
        transform={`translate(13 ${l.inner.y + l.inner.h / 2}) rotate(-90)`}
        textAnchor="middle"
      >
        {yLabel}
      </text>
    </svg>
  );
}
