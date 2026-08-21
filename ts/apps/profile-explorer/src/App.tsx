import { useCallback, useMemo, useState } from 'react';
import {
  analyze,
  computeLoss,
  fitTargets,
  generateManifest,
  measureBatch,
  randomSeed,
  seedFrom,
  synthesizeHumanTraces,
  trimToMovement,
  type CalibratedProfile,
  type PlotSeries,
  type Theta,
} from '@pie/core';
import referenceProfile from '../../../../data/profiles/ref-synthetic-0001.calibrated.json';
import { LinePlot } from './LinePlot.js';

/** Gestures per residual evaluation. Small enough to stay interactive. */
const M = 120;
const OVERLAY_N = 12;

const THETA_KEYS: { key: keyof Theta; label: string; max: number; effect: string }[] = [
  { key: 'kappa_T', label: 'κ_T', max: 3, effect: 'primary submovement duration → time_to_peak_frac' },
  { key: 'kappa_v', label: 'κ_v', max: 3, effect: 'global speed scale → peak velocity, duration' },
  { key: 'kappa_drift', label: 'κ_drift', max: 4, effect: 'drift amplitude → curvature, path efficiency' },
  { key: 'kappa_tremor', label: 'κ_tremor', max: 4, effect: 'tremor sigma → velocity spread' },
  { key: 'kappa_corr', label: 'κ_corr', max: 4, effect: 'corrective share → submovement count, tail' },
];

/**
 * Profile explorer.
 *
 * Everything on this page runs in the browser: the generator, the Phase 1
 * analyser and Stage E's own loss function. That is only possible because
 * @pie/core is isomorphic — the same `measureBatch` and `computeLoss` the
 * offline calibrator optimises against are imported here directly, so the
 * residuals shown are the residuals the DoD grades, not a re-derivation.
 */
export function App(): JSX.Element {
  const [profile, setProfile] = useState<CalibratedProfile>(
    referenceProfile as unknown as CalibratedProfile,
  );
  const [theta, setTheta] = useState<Theta>(
    () => ({ ...(referenceProfile as unknown as CalibratedProfile).theta }),
  );
  const [seed, setSeed] = useState(() => seedFrom('explorer', 0));
  const [chord, setChord] = useState(() =>
    Math.round((referenceProfile as unknown as CalibratedProfile).metadata.capture.median_chord_px),
  );

  const targets = useMemo(() => fitTargets(profile), [profile]);

  const residuals = useMemo(() => {
    const measured = measureBatch(profile, theta, { m: M, seedLabel: 'explorer' });
    return computeLoss(measured, targets).residuals;
  }, [profile, theta, targets]);

  const worst = useMemo(
    () => Math.max(...Object.values(residuals).map(Math.abs)),
    [residuals],
  );

  const origin = { x: 40, y: 200 };
  const to = { x: origin.x + chord, y: origin.y };

  // Overlay: held-out "human" traces against gestures at the current theta.
  const overlay = useMemo(() => {
    const withTheta = { ...profile, theta };
    const humans = synthesizeHumanTraces(OVERLAY_N, 'explorer-human');
    const path: PlotSeries[] = [];
    const speed: PlotSeries[] = [];

    const add = (samples: { x: number; y: number; t: number }[], key: string) => {
      const k = analyze(trimToMovement(samples));
      const { lo, hi } = k.win;
      const p: { x: number; y: number }[] = [];
      const v: { x: number; y: number }[] = [];
      const span = Math.max(1e-9, k.t[hi] - k.t[lo]);
      for (let i = lo; i <= hi; i++) {
        p.push({ x: k.xs[i] - k.xs[lo], y: -(k.ys[i] - k.ys[lo]) });
        v.push({ x: (k.t[i] - k.t[lo]) / span, y: k.v[i] });
      }
      path.push({ key, points: p });
      speed.push({ key, points: v });
    };

    for (const h of humans) add(h.samples, 'human');
    for (let i = 0; i < OVERLAY_N; i++) {
      const c = analyze(humans[i].samples).scalars.chord_px;
      add(generateManifest(withTheta, origin, { x: origin.x + c, y: origin.y }, seedFrom('explorer-syn', i)).samples, 'synth');
    }
    return { path, speed };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, theta]);

  // One gesture, inspectable by seed — the same seed reproduces it exactly.
  const single = useMemo(() => {
    try {
      const m = generateManifest({ ...profile, theta }, origin, to, seed);
      const k = analyze(m.samples);
      const { lo, hi } = k.win;
      const v: { x: number; y: number }[] = [];
      const a: { x: number; y: number }[] = [];
      const span = Math.max(1e-9, k.t[hi] - k.t[lo]);
      for (let i = lo; i <= hi; i++) {
        v.push({ x: (k.t[i] - k.t[lo]) / span, y: k.v[i] });
        a.push({ x: (k.t[i] - k.t[lo]) / span, y: k.a[i] });
      }
      return { manifest: m, k, v, a, error: null as string | null };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) } as const;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, theta, seed, chord]);

  const loadFile = useCallback((file: File) => {
    file.text().then((text) => {
      try {
        const parsed = JSON.parse(text) as CalibratedProfile;
        if (!parsed.metadata?.profile_id) throw new Error('not a PIE profile');
        setProfile(parsed);
        setTheta(
          parsed.theta ?? {
            kappa_T: 1,
            kappa_v: 1,
            kappa_drift: 1,
            kappa_tremor: 1,
            kappa_corr: 1,
          },
        );
        setChord(Math.round(parsed.metadata.capture.median_chord_px));
      } catch (err) {
        alert(`Could not load profile: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  }, []);

  const calibrated = profile.theta;

  return (
    <main>
      <h1>Profile explorer</h1>
      <p className="sub">
        {profile.metadata.profile_id} &middot; {profile.metadata.trace_count} traces &middot;{' '}
        {profile.metadata.gesture} &middot; median chord{' '}
        {profile.metadata.capture.median_chord_px.toFixed(0)} px
      </p>

      {profile.metadata.source === 'synthetic-fixture' && (
        <div className="banner">
          <strong>This profile was not fitted from a human.</strong>{' '}
          <code>metadata.source = &quot;synthetic-fixture&quot;</code> — the traces come
          from the sigma-lognormal stand-in. Everything here measures the pipeline.
        </div>
      )}

      <div className="card">
        <div className="row">
          <label className="note">
            Load a profile:{' '}
            <input
              type="file"
              accept="application/json"
              onChange={(e) => e.target.files?.[0] && loadFile(e.target.files[0])}
            />
          </label>
        </div>
      </div>

      <div className="grid2">
        <div className="card">
          <h2>theta</h2>
          <div className="sliders">
            {THETA_KEYS.map(({ key, label, max, effect }) => (
              <label key={key} title={effect}>
                <span>
                  {label}
                  <br />
                  <span className="note" style={{ fontSize: 11 }}>
                    {effect.split('→')[1]?.trim()}
                  </span>
                </span>
                <input
                  type="range"
                  min={0}
                  max={max}
                  step={0.01}
                  value={theta[key]}
                  onChange={(e) => setTheta((t) => ({ ...t, [key]: Number(e.target.value) }))}
                />
                <span className="val">{theta[key].toFixed(2)}</span>
              </label>
            ))}
          </div>
          <div className="row" style={{ marginTop: 10 }}>
            <button onClick={() => setTheta({ ...calibrated })}>Reset to calibrated</button>
            <button
              onClick={() =>
                setTheta({ kappa_T: 1, kappa_v: 1, kappa_drift: 1, kappa_tremor: 1, kappa_corr: 1 })
              }
            >
              theta = 1
            </button>
          </div>
          <p className="note" style={{ marginTop: 12 }}>
            Stage E searches this space offline. Dragging a slider here re-runs the same
            loss over {M} freshly generated gestures.
          </p>
        </div>

        <div className="card">
          <h2>Round-trip residuals</h2>
          <div className="kpi" style={{ marginBottom: 14 }}>
            <div>
              <small>worst residual</small>
              <span className={`big ${worst < 0.25 ? 'ok' : 'bad'}`}>{worst.toFixed(3)}σ</span>
              <span className="note">§6.7 requires &lt; 0.25</span>
            </div>
          </div>
          <table>
            <tbody>
              {targets.map((t) => {
                const r = residuals[t.key];
                const frac = Math.min(1, Math.abs(r) / 0.5);
                const ok = Math.abs(r) < 0.25;
                return (
                  <tr key={t.key}>
                    <td style={{ fontSize: 12 }}>{t.key}</td>
                    <td className="residcell">
                      <span className="residbar">
                        <span className="mid" />
                        <span
                          className="fill"
                          style={{
                            background: ok ? 'var(--ok)' : 'var(--bad)',
                            left: r < 0 ? `${50 - frac * 50}%` : '50%',
                            width: `${frac * 50}%`,
                          }}
                        />
                      </span>
                    </td>
                    <td className={`num ${ok ? 'ok' : 'bad'}`}>{r.toFixed(3)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <h2>Human vs generated, shared axes</h2>
        <div className="legend">
          <span>
            <span className="swatch sw-human" />
            human (held out)
          </span>
          <span>
            <span className="swatch sw-synth" />
            generated at current theta
          </span>
        </div>
        <div className="grid2">
          <LinePlot
            series={overlay.path}
            xLabel="x offset from start (px)"
            yLabel="y offset (px)"
            equalAspect
            height={240}
          />
          <LinePlot
            series={overlay.speed}
            xLabel="normalised time"
            yLabel="speed (px/s)"
            xRange={[0, 1]}
            height={240}
          />
        </div>
      </div>

      <div className="card">
        <h2>Single gesture</h2>
        <div className="row" style={{ marginBottom: 12 }}>
          <label className="note">
            seed{' '}
            <input
              className="mono"
              size={34}
              value={seed}
              onChange={(e) => setSeed(e.target.value.trim())}
            />
          </label>
          <button onClick={() => setSeed(randomSeed())}>New seed</button>
          <label className="note">
            chord{' '}
            <input
              type="number"
              min={40}
              max={1200}
              value={chord}
              onChange={(e) => setChord(Number(e.target.value))}
              style={{ width: 80 }}
            />{' '}
            px
          </label>
        </div>
        {single.error ? (
          <p className="bad">{single.error}</p>
        ) : (
          <>
            <div className="kpi" style={{ marginBottom: 14 }}>
              <div>
                <small>samples</small>
                <span className="big">{single.manifest!.samples.length}</span>
              </div>
              <div>
                <small>duration</small>
                <span className="big">{single.k!.scalars.duration_ms.toFixed(0)}</span>
                <span className="note">ms</span>
              </div>
              <div>
                <small>peak velocity</small>
                <span className="big">{single.k!.scalars.peak_velocity_px_s.toFixed(0)}</span>
                <span className="note">px/s</span>
              </div>
              <div>
                <small>time to peak</small>
                <span className="big">{single.k!.scalars.time_to_peak_frac.toFixed(2)}</span>
                <span className="note">of duration</span>
              </div>
              <div>
                <small>path efficiency</small>
                <span className="big">{single.k!.scalars.path_efficiency.toFixed(4)}</span>
              </div>
              <div>
                <small>submovements</small>
                <span className="big">{single.k!.scalars.submovement_count}</span>
              </div>
            </div>
            <div className="grid2">
              <LinePlot
                series={[{ key: 'synth', points: single.v! }]}
                xLabel="normalised time"
                yLabel="speed (px/s)"
                xRange={[0, 1]}
                height={200}
              />
              <LinePlot
                series={[{ key: 'synth', points: single.a! }]}
                xLabel="normalised time"
                yLabel="tangential accel (px/s²)"
                xRange={[0, 1]}
                height={200}
              />
            </div>
            <p className="note" style={{ marginTop: 10 }}>
              The seed reproduces this gesture exactly — paste one from a lab report to
              inspect the trial it came from.
            </p>
          </>
        )}
      </div>
    </main>
  );
}
