import { useMemo } from 'react';
import { analyze, type PlotSeries } from '@pie/core';
import { LinePlot } from './LinePlot.js';

/** A pointer sample as every surface in this repo records it. */
export type StatSample = { x: number; y: number; t: number };

export type GestureStatsProps = {
  /** Samples for the most recent gesture. Empty until one has happened. */
  samples: readonly StatSample[];
  /** What the gesture was, for the empty-state copy. */
  what?: string;
};

/**
 * Kinematics of the last gesture a challenge page observed.
 *
 * The same panel the capture studio shows, on the challenge itself, so the
 * numbers a detector is reasoning about are visible while you play with it —
 * including when the agent buttons drive the page, since delivered motion
 * produces ordinary pointer events the page records like any other.
 *
 * Everything here comes from `analyze` in @pie/core: the *same* Phase 1
 * analyser the fitter and the discriminator use. A challenge page computing its
 * own idea of "peak velocity" would be a second definition of the quantity the
 * thesis reports, which is the drift §2 exists to prevent.
 *
 * Note this is not the detector's score. The detector keys on its own features
 * and has its own table; this is the raw kinematic description underneath, and
 * the two are deliberately separate.
 */
export function GestureStats({ samples, what = 'gesture' }: GestureStatsProps): JSX.Element {
  const stats = useMemo(() => {
    // `analyze` needs a real gesture; a click or two is not one, and asking it
    // to describe three samples produces confident nonsense rather than an error.
    if (samples.length < 8) return null;
    try {
      const k = analyze(samples as StatSample[]);
      const { lo, hi } = k.win;
      const span = Math.max(1e-9, k.t[hi] - k.t[lo]);

      const speed: { x: number; y: number }[] = [];
      for (let i = lo; i <= hi; i++) {
        speed.push({ x: (k.t[i] - k.t[lo]) / span, y: k.v[i] });
      }

      const gaps: number[] = [];
      for (let i = 1; i < samples.length; i++) gaps.push(samples[i].t - samples[i - 1].t);
      gaps.sort((a, b) => a - b);
      const medianInterval = gaps.length ? gaps[Math.floor(gaps.length / 2)] : Number.NaN;

      return { k, speed, medianInterval, count: samples.length };
    } catch {
      return null;
    }
  }, [samples]);

  if (!stats) {
    return (
      <div className="card">
        <h2>Stats</h2>
        {samples.length === 0 ? (
          <p className="note">
            no {what} recorded yet — the kinematics of the last one appear here, analysed
            with the same code the fitter uses
          </p>
        ) : (
          // Not a blank slate: a gesture arrived and was too sparse to describe.
          // On a challenge page that is the interesting case, because the crudest
          // automation is the one that produces the fewest events — so say what
          // happened rather than showing the same "nothing yet" as an idle page.
          <p className="bad">
            Only {samples.length} pointer{' '}
            {samples.length === 1 ? 'event' : 'events'} in that {what} — fewer than the 8 the
            analyser needs, so there is no velocity profile to show. Worth noting rather than
            shrugging at: a gesture this sparse gives a detector almost nothing to key on.
          </p>
        )}
      </div>
    );
  }

  const { k, speed, medianInterval, count } = stats;
  const s = k.scalars;
  // At or above ~12 ms the stream is frame-aligned, which describes the
  // compositor rather than the hand — the same threshold the capture studio warns on.
  const frameLimited = medianInterval >= 12;
  const series: PlotSeries[] = [{ key: 'accent', points: speed }];

  return (
    <div className="card">
      <h2>Stats</h2>
      <div className="grid2">
        <table>
          <tbody>
            <tr>
              <td>samples</td>
              <td className="num">{count}</td>
            </tr>
            <tr>
              <td>duration</td>
              <td className="num">{s.duration_ms.toFixed(0)} ms</td>
            </tr>
            <tr>
              <td>peak velocity</td>
              <td className="num">{s.peak_velocity_px_s.toFixed(0)} px/s</td>
            </tr>
            <tr>
              <td>time to peak</td>
              <td className="num">{s.time_to_peak_frac.toFixed(2)} of duration</td>
            </tr>
            <tr>
              <td>path efficiency</td>
              <td className="num">{s.path_efficiency.toFixed(4)}</td>
            </tr>
            <tr>
              <td>submovements</td>
              <td className="num">{s.submovement_count}</td>
            </tr>
            <tr>
              <td>median interval</td>
              <td className={`num ${frameLimited ? 'bad' : 'ok'}`}>
                {medianInterval.toFixed(1)} ms
              </td>
            </tr>
            <tr>
              <td>sub-pixel fraction</td>
              <td className="num">{s.subpixel_fraction.toFixed(3)}</td>
            </tr>
          </tbody>
        </table>
        <div>
          <LinePlot
            series={series}
            xLabel="normalised time"
            yLabel="speed (px/s)"
            xRange={[0, 1]}
            height={210}
          />
          <p className="note">
            Speed profile. A human pull is asymmetric — a fast ballistic rise and a slower
            corrective tail; a straight constant-velocity path is a flat line.
          </p>
        </div>
      </div>
    </div>
  );
}
