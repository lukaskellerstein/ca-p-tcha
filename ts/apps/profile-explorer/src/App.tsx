import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  analyze,
  computeLoss,
  fitProfileWithReport,
  fitTargets,
  generateManifest,
  measureBatch,
  MIN_TRACES,
  randomSeed,
  RECOMMENDED_TRACES,
  seedFrom,
  synthesizeHumanTraces,
  trimToMovement,
  type CalibratedProfile,
  type KinematicProfile,
  type PlotSeries,
  type RawTrace,
  type Theta,
} from '@pie/core';
import { LinePlot } from '@pie/ui';
import type { CalibrateRequest, CalibrateResponse } from './calibrate.worker.js';
import referenceProfile from '../../../../data/profiles/ref-synthetic-0001.calibrated.json';

/** Gestures per residual evaluation. Small enough to stay interactive. */
const M = 120;
const OVERLAY_N = 12;

/**
 * Two seed labels, deliberately different — the same split
 * `scripts/calibrate-profile.ts` makes.
 *
 * Stage E optimises theta against the draws `CALIBRATE_SEED_LABEL` produces, so
 * the residual it reports is in-sample by construction and biased low. The panel
 * on this page grades `SEED_LABEL`, a sequence the solver never saw, and *that*
 * is the number worth believing. Collapsing the two so the screen shows one
 * tidy figure is how a profile comes to look like it passes §6.7 when it does
 * not: on a 24-trace capture the in-sample figure lands at 0.230σ and the
 * held-out one at 0.39σ, on opposite sides of the 0.25 threshold.
 */
const SEED_LABEL = 'explorer';
const CALIBRATE_SEED_LABEL = 'explorer-calibrate';

/** theta before any calibration has been run: the generator's neutral point. */
const NEUTRAL_THETA: Theta = {
  kappa_T: 1,
  kappa_v: 1,
  kappa_drift: 1,
  kappa_tremor: 1,
  kappa_corr: 1,
};

/**
 * What a dropped file turned out to be.
 *
 * The capture studio exports `RawTrace[]` and the offline pipeline exports a
 * fitted profile, so the explorer is handed two quite different shapes through
 * one file input. Sniffing them apart here is what lets a capture go straight
 * from the studio into this page without a detour through a terminal.
 */
type Loaded =
  | { kind: 'profile' }
  | { kind: 'fitted'; traceCount: number; warnings: string[] };

/** Progress of an in-page Stage E run. `null` when none has been started. */
type CalibrationState =
  | null
  | { state: 'running'; iteration: number; loss: number | null }
  | { state: 'done'; worstResidual: number; elapsedMs: number }
  | { state: 'error'; message: string };

/** Detect a raw traces export without trusting it: every element must look like a trace. */
function asTraces(parsed: unknown): RawTrace[] | null {
  if (!Array.isArray(parsed) || parsed.length === 0) return null;
  const ok = parsed.every(
    (t): t is RawTrace =>
      !!t &&
      typeof t === 'object' &&
      Array.isArray((t as RawTrace).samples) &&
      typeof (t as RawTrace).meta?.gesture === 'string',
  );
  return ok ? (parsed as RawTrace[]) : null;
}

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
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'profile' });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [calibration, setCalibration] = useState<CalibrationState>(null);
  const workerRef = useRef<Worker | null>(null);

  const targets = useMemo(() => fitTargets(profile), [profile]);

  const residuals = useMemo(() => {
    const measured = measureBatch(profile, theta, { m: M, seedLabel: SEED_LABEL });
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
      setLoadError(null);
      try {
        const parsed: unknown = JSON.parse(text);

        // A raw capture: fit it here rather than sending the user to a terminal.
        // `fitProfileWithReport` is the same function `npm run fit` calls — it
        // moved into @pie/core precisely so this page could run it (§2).
        const traces = asTraces(parsed);
        if (traces) {
          if (traces.length < MIN_TRACES) {
            throw new Error(
              `${traces.length} traces is below the ${MIN_TRACES} the fitter requires — ` +
                'a sigma fitted to fewer is mostly sampling error. Capture more and re-export.',
            );
          }
          const { profile: fitted, warnings } = fitProfileWithReport(traces, {
            source: 'capture',
            profileId: `local-fit-${file.name.replace(/\.traces\.json$/, '')}`,
          });
          // Fitted, not calibrated: theta is the generator's neutral point until
          // Stage E runs. Showing a calibrated profile's theta here would be a
          // number nothing produced.
          setProfile({ ...fitted, theta: NEUTRAL_THETA } as CalibratedProfile);
          setTheta({ ...NEUTRAL_THETA });
          setChord(Math.round(fitted.metadata.capture.median_chord_px));
          setLoaded({ kind: 'fitted', traceCount: traces.length, warnings });
          setCalibration(null);
          return;
        }

        const p = parsed as CalibratedProfile;
        if (!p?.metadata?.profile_id) {
          throw new Error(
            'not a PIE profile, and not a raw traces export either. Expected either a ' +
              'fitted profile (an object with metadata.profile_id) or the capture ' +
              "studio's `*.traces.json` (an array of {samples, meta}).",
          );
        }
        setProfile(p);
        setTheta(p.theta ?? { ...NEUTRAL_THETA });
        setChord(Math.round(p.metadata.capture.median_chord_px));
        setLoaded({ kind: 'profile' });
        setCalibration(null);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : String(err));
      }
    });
  }, []);

  /**
   * Run Stage E in a worker.
   *
   * Deliberately not on the main thread: this is tens of seconds of solver, and
   * a frozen tab is indistinguishable from a crash.
   */
  const runCalibration = useCallback(() => {
    workerRef.current?.terminate();
    const worker = new Worker(new URL('./calibrate.worker.ts', import.meta.url), {
      type: 'module',
    });
    workerRef.current = worker;
    setCalibration({ state: 'running', iteration: 0, loss: null });

    worker.onmessage = (ev: MessageEvent<CalibrateResponse>) => {
      const msg = ev.data;
      if (msg.kind === 'progress') {
        setCalibration({ state: 'running', iteration: msg.iteration, loss: msg.loss });
        return;
      }
      worker.terminate();
      workerRef.current = null;
      if (msg.kind === 'error') {
        setCalibration({ state: 'error', message: msg.message });
        return;
      }
      setProfile(msg.profile);
      setTheta({ ...msg.profile.theta });
      setCalibration({
        state: 'done',
        worstResidual: msg.worstResidual,
        elapsedMs: msg.elapsedMs,
      });
    };

    const req: CalibrateRequest = {
      profile: profile as KinematicProfile,
      m: M,
      seedLabel: CALIBRATE_SEED_LABEL,
    };
    worker.postMessage(req);
  }, [profile]);

  // A worker outlives the component unless it is told not to.
  useEffect(() => () => workerRef.current?.terminate(), []);

  const calibrated = profile.theta;
  const calibrating = calibration?.state === 'running';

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
            Load a profile or a capture:{' '}
            <input
              type="file"
              accept="application/json"
              onChange={(e) => e.target.files?.[0] && loadFile(e.target.files[0])}
            />
          </label>
          {loaded.kind === 'fitted' && (
            <button className="primary" onClick={runCalibration} disabled={calibrating}>
              {calibrating ? 'Calibrating…' : 'Calibrate (Stage E)'}
            </button>
          )}
        </div>
        <p className="note" style={{ marginTop: 8 }}>
          Takes either a fitted profile from <code>data/profiles/</code> or the capture
          studio&rsquo;s <code>*.traces.json</code> — a raw export is fitted here, with the
          same fitter <code>npm run fit</code> uses.
        </p>

        {loadError && (
          <div className="banner" style={{ marginTop: 10 }}>
            <strong>Could not load that file.</strong> {loadError}
          </div>
        )}

        {loaded.kind === 'fitted' && (
          <div className="banner" style={{ marginTop: 10 }}>
            <strong>Fitted in the browser from {loaded.traceCount} raw traces.</strong>{' '}
            {calibration?.state === 'done' ? (
              <>
                Calibrated here too, in {(calibration.elapsedMs / 1000).toFixed(1)} s. Stage E
                reached{' '}
                <strong>{calibration.worstResidual.toFixed(3)}σ</strong> on its own draws;
                the panel below re-measures on a{' '}
                <strong>held-out</strong> seed sequence and reads{' '}
                <strong className={worst < 0.25 ? 'ok' : 'bad'}>{worst.toFixed(3)}σ</strong>
                {worst >= 0.25 && <> — §6.7 wants &lt; 0.25, so this profile does not meet it</>}.
                The first number is in-sample and always the kinder of the two; the second is
                the one to quote.
              </>
            ) : (
              <>
                <code>theta = 1</code> — this profile is <strong>fitted but not
                calibrated</strong>, so the residuals below are what the generator does
                before Stage E, not after. Run Calibrate, or{' '}
                <code>npm run calibrate</code> offline.
              </>
            )}
            {loaded.warnings.length > 0 && (
              <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
                {loaded.warnings.map((w) => (
                  <li key={w} className="note">
                    {w}
                  </li>
                ))}
              </ul>
            )}
            {loaded.traceCount < RECOMMENDED_TRACES && (
              <p className="note" style={{ margin: '8px 0 0' }}>
                Captured motion is biometric data (§0) — this file was read in the page and
                never uploaded.
              </p>
            )}
          </div>
        )}

        {calibration?.state === 'running' && (
          <p className="note" style={{ marginTop: 10 }}>
            Stage E, iteration {calibration.iteration}
            {calibration.loss !== null && <> · loss {calibration.loss.toFixed(4)}</>} — runs in
            a worker, so this page stays live. Tens of seconds is normal.
          </p>
        )}
        {calibration?.state === 'error' && (
          <div className="banner" style={{ marginTop: 10 }}>
            <strong>Calibration failed.</strong> {calibration.message}
          </div>
        )}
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
