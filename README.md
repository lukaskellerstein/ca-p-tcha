# PIE — Parametric Imitation Engine

Adversarial test harness for a behavioural CAPTCHA **you own**. It captures the
statistical signature of a human pointer gesture, fits a model to it, and
synthesises fresh gestures whose measured statistics match the source
distribution — then measures how well its own output holds up against a
detector, and reports which features give it away.

Implements [`docs/my-specs/01-parametric-imitation-engine.md`](docs/my-specs/01-parametric-imitation-engine.md).

> **Scope.** Targets must be systems you own or are explicitly authorised to
> test. The lab's target URL comes from config and defaults to `localhost`; no
> third-party endpoint is hardcoded anywhere in this repo. Captured human motion
> is biometric data — it stays in `data/raw/`, which is gitignored.

---

## Quick start

```bash
npm install
npx playwright install chromium

npm run bootstrap      # synthesise stand-in traces -> fit -> calibrate
npm run check          # typecheck + lint + 50 unit tests
npm run serve          # http://localhost:3000  (capture app + slider target)
npm run lab            # run the red-team lab -> lab/report.html
npm run test:e2e       # 9 browser tests (needs the above)
```

## What it produces

`npm run lab` writes `lab/report.html`: pass/fail rates with Wilson intervals,
the detector's score distribution, discriminator ROC AUC with cross-validation
error bars, a ranked table of **which feature gives the generator away**,
delivery-fidelity figures, and human-versus-synthetic overlays of path, `v(t)`,
`a(t)` and `κ(s)` on shared axes.

The primary output is a *measurement*, not a pass/fail trophy. An AUC of 0.5
means indistinguishable **to that feature set** — which is not the same thing as
"human".

## Current results

Against the bundled local slider target, on the reference profile:

| Measurement | Result |
| --- | --- |
| Round-trip (§6.7), 9 fit targets on held-out seeds | worst residual **0.124σ** (bound: 0.25σ) |
| Delivery fidelity (§8.5), raw CDP dispatch | **12/12** within tolerance, median peak-velocity error **0.1%** |
| Negative control (§8.5) | AUC **1.000** — the lab detects an obvious robot |
| Discriminator vs held-out "human" | GBT AUC **0.943 ± 0.017**, logistic **0.882 ± 0.048** |
| Detector verdicts | PIE 12/12 pass; negative control 0/5 pass |

The generator is *not* indistinguishable — AUC 0.94 is a long way from 0.5 — and
no single feature dominates (the best solo feature reaches 0.69). That is the
honest result, and the report names the offenders.

**The reference profile is not fitted from a human.** `npm run bootstrap` uses a
sigma-lognormal stand-in (`src/capture/synthetic-human.ts`), deliberately built
on a *different* motor model from the generator so the round trip is a real
test rather than `a === a`. Every profile it produces is stamped
`metadata.source = "synthetic-fixture"` and every report says so in a banner.

### Fitting a real profile

```bash
npm run serve                 # drag at /capture until you have 20+ traces, export
cp ~/Downloads/capture-*.traces.json data/raw/
npm run fit                   # -> data/profiles/<uuid>.json
npm run calibrate <uuid>      # -> <uuid>.calibrated.json, with a held-out round trip
```

## Layout

```
src/
  kinematics/   the analyser — the ruler everything else measures with
  capture/      page recorder, profile fitter, JSON Schema, synthetic stand-in
  core/         PRNG, geometry, timing, emission, generation, calibration
  lab/          adapter, trial runner, discriminator, report, baselines
  driver/       PIEDriver public API
app/            capture app and the local slider target (with its detector)
schema/         kinematic-profile.schema.json
data/profiles/  committed profiles      data/raw/ — gitignored biometric data
```

Build order is strictly sequential and each phase's Definition of Done is a test
file: `test/kinematics.spec.ts` (§4.3), `test/capture.spec.ts` (§5.4),
`test/generate.spec.ts` (§6.7), `test/lab.e2e.spec.ts` (§8.5, §9.1).

---

## Deviations from the spec, and why

Every one of these came out of a measurement. They are listed because a spec
deviation you cannot justify is a bug you have not found yet.

**§6.5 — the quantiser formula limit-cycles.** As written,
`raw = target − emitted_prev + carry; delta = round(raw); carry = raw − delta`
is a double integrator: `emitted_prev` already lags the target by the rounding
residual, so adding `carry` counts it twice. Fed a *stationary* target it never
settles — it oscillates ±1 px forever, and a motionless pointer emits a 125 px/s
dither train. Quantising `target_i − target_{i−1}` instead — the literal reading
of "round the delta between consecutive samples" — preserves the sub-pixel
intent and is stable at rest. This one bug was inflating measured gesture
duration by 40% and inverting the velocity skew.

**§4.2 — curvature is measured along arc length, not time.** The formula is the
one the spec gives; the difference is what the prime means. Differentiating in
time divides by `v³`, so at 6 px/s — one notch above `V_MIN` — half a pixel of
sensor noise reads as a curvature of 50 (a 0.02 px radius). Measured that way,
`curvature_abs.mu` came out at **10.1** against an expected ~0.002. Curvature is
a property of the *shape*, and the profile files it under `geometry`, so it is
measured per unit distance travelled, with the tangent-angle form (`κ = dθ/ds`,
the definition the formula is derived from) so that cusps at direction reversals
saturate instead of diverging. On a constant-speed circular arc the two
definitions agree exactly at `1/R`, which the §4.3 test pins.

**§4.2 — two extra gates on the analyser.** Curvature also requires the path to
advance ≥ 4 px within the smoothing window, because below that the window
contains less than one quantisation step and its "direction" is dither. And a
sample counts as active only if the raw interval it falls inside actually went
somewhere: a dwell is a *gap* in a real event stream, and PCHIP spreads whatever
motion bracketed that gap smoothly across it, inventing 150 ms of movement that
never happened.

**§6.3 — three fixes to the submovement model**, all found by the round trip.
`primary_amplitude_frac` is bounded above by 1 by construction (it is a share of
path length) but stored as an unbounded normal; drawn naively, a quarter of
gestures ran their correctives *backwards* and manufactured 2.6% of chord in
overshoot against a profile measuring zero. The generated submovement count has
a floor of 2, because a single minimum-jerk kernel is exactly symmetric and
gives `time_to_peak_frac = 0.50` — the symmetric-bell signature §5.3 warns
against. And corrective duration scales as `√amplitude` (the minimum-jerk
relation at constant peak acceleration): a fixed fraction of `T₁` makes a large
correction *faster* than the reach it corrects, while linear scaling makes every
correction equally prominent and leaves `κ_corr` with nothing to do.

**§5.3 — one added profile field.** `geometry.control_point_perp_correlation`.
The marginals alone are not enough: drawn independently, about a fifth of paths
get opposite-sign perpendicular offsets and bow into an S, which no hand does
and which costs a percent of path efficiency — several sigma on a statistic
whose sigma is 0.009. Also `metadata.capture.median_chord_px`, so the calibrator
knows at what distance the absolute timings were measured.

**§6.6 — a second optimiser pass.** §6.6 defines an L2 loss; §6.7 grades on a
max-norm. Those are different objectives with different optima: converged (four
restarts, 200 iterations, same point), the L2 optimum parked
`submovement_count` at 0.34σ while driving six other targets below 0.1. A
minimax polish pass optimises the quantity the DoD actually grades.

**§6.2 — drift is anchored at both endpoints.** The raw harmonic sum is non-zero
at σ = 0 and 1, displacing both endpoints by up to ~1.8·A. Subtracting the
linear ramp keeps the harmonic content and its curvature contribution while
pinning the gesture to A and B, because a drag has to land on the handle.
`anchorEndpoints: false` restores the literal formula.

**§10 — the straight-line guardrail is graded as a population property.**
`path_efficiency ≥ 0.999` applied per-path is too tight to be a statement about
synthesis: one of the 60 source traces the reference profile was fitted from
already exceeds it (max 0.99952), because a short confident drag really is
almost straight. Enforcing it on every generated path would mean refusing to
reproduce the top ~2% of the human distribution. It is graded instead as "no
path straight to machine precision, and the population no straighter than the
humans'". Likewise the Fréchet uniqueness bound: 3.4% of pairs come within 5 px,
which is a thin tail of a distribution with a median of 12.1 px, not replay.

**§8.2 — raw CDP dispatch is the default.** The spec offers it as a fallback
"if CDP latency proves too noisy". Measured over 14 trials: `page.mouse` gives
10/14 within tolerance with a 30.8% worst-case peak-velocity error; raw CDP with
explicit timestamps gives **14/14** and a 0.6% worst case. `PIE_CDP=0` to
compare.

## Known limitations

- **`noise.tremor_hz` is measured but unused by Stage D.** §6.5 specifies white
  per-sample tremor, which does not reproduce a narrowband peak. Passing
  `tremorMode: 'narrowband'` drives an oscillator at the profile's measured
  frequency instead and lowers discriminator AUC from **0.943 to 0.884** — a
  concrete example of the lab doing its job.
- **No Fitts's law.** `duration_ms` is a single distribution with no dependence
  on distance, so an 800 px drag takes the same ~560 ms as a 260 px one and
  reaches 3000 px/s. Shape transfers across scale (path efficiency stays inside
  the profile band); absolute timing does not.
- **The bundled detector is deliberately simple** so its findings are about
  behaviour rather than an opaque model. Its thresholds sit at roughly the 2nd
  percentile of the stand-in's traffic.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `PIE_TARGET_URL` | `http://localhost:3000` | Lab target. Warns if not localhost. |
| `PIE_TRIALS` | `30` | Trials per lab run. |
| `PIE_CDP` | `1` | `0` to dispatch via `page.mouse` instead. |
| `PIE_HEADLESS` | `1` | `0` to watch the browser. |
| `PIE_PORT` | `3000` | Server port. |
