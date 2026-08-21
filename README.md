# ca-p-tcha

**Do current CAPTCHAs still separate humans from AI agents?**

Not *can* one be beaten — that answer is known and uninteresting. The question
this repo measures is **which behavioural signals still carry information**
against a competent agent, and how much. An agent attempts a challenge; the
challenge's own detector and an offline discriminator judge the attempt; the
report ranks the features that gave the agent away.

Those findings are the input to designing stronger CAPTCHAs, which is the point
of the exercise. The deliverable is a published measurement, never a working
bypass.

> **Scope.** Targets are systems you own, or a vendor's own public demo page,
> named one at a time. The lab's target URL comes from config and defaults to
> `localhost`; no third-party endpoint is hardcoded anywhere in this repo.
> Captured human motion is biometric data — it stays in `data/raw/`, which is
> gitignored and never leaves the machine that recorded it. Full protocol:
> [`.claude/rules/13-research-ethics.md`](.claude/rules/13-research-ethics.md).

---

## The two halves

**Agents perceive and decide; PIE delivers.**

```mermaid
flowchart LR
    A["Agent<br/>LLM / VLM / scripted"] -->|"what: which tile,<br/>which target x"| B["@pie/core<br/>generative engine"]
    B -->|"how: path, v(t),<br/>sampling, quantisation"| C["Target app<br/>+ its own detector"]
    C -->|solved?| D["Trial record"]
    C -->|flagged?| D
    D --> E["Discriminator<br/>+ feature ranking"]
```

The seam is load-bearing. A perception improvement and a motor improvement have
to be attributable separately, or no result can say which one moved the number —
and it keeps motor-model work measurable without paying for a model run.

## What a trial measures

Two outcomes, never one:

| Outcome | Source | Means |
| --- | --- | --- |
| `solved` | the challenge app | the agent produced the right answer |
| `flagged` | the target's detector, and the discriminator's AUC | the behaviour was distinguishable |

**Solved *and* flagged means the CAPTCHA worked.** That is a finding, not a
failure, and reporting solve rate alone is the mistake this repo exists to avoid.
An AUC of 0.5 means indistinguishable *to that feature set* — which is not the
same thing as "human".

## Quick start

```bash
npm install                # npm workspaces: links packages/* and apps/*
npx playwright install chromium

npm run bootstrap          # synthesise stand-in traces -> fit -> calibrate
npm run check              # typecheck + lint + 57 unit tests
npm run serve              # builds the apps, serves them on http://localhost:3000
npm run lab                # run the lab -> reports/report.html
npm run test:e2e           # 12 browser tests
```

For hot-reload development of an app, use its own dev server instead:

```bash
npm run dev:target         # :3001  the slider challenge
npm run dev:capture        # :3002  the capture studio
npm run dev:explorer       # :3003  the profile explorer
npm run dev:tiles          # :3004  the tile challenge
```

The lab runs against any registered target:

```bash
npm run lab                     # slider (default)
PIE_TARGET=tiles npm run lab    # a sequence of clicks instead of one drag
```

## Repository structure

An npm-workspaces monorepo: libraries in `packages/`, apps in `apps/`.

```text
packages/
  core/        @pie/core  — ISOMORPHIC. Analyser, seeded PRNG, generative
               engine, calibration, the injectable page recorder, plot maths.
               No node:*, no Playwright, no ajv. This is what the apps bundle.
  lab/         @pie/lab   — NODE ONLY. Profile fitting + JSON Schema, target
               adapter, trial runner, naive baselines, discriminator, report
               renderer, driver.
apps/
  target-slider/     a drag challenge, plus the detector you own
  target-tiles/      a click-sequence challenge, and its own detector
  capture-studio/    record real human drags and export them for fitting
  profile-explorer/  load a profile, move theta, watch the residuals
scripts/       CLIs: bootstrap, fit, calibrate, lab, serve
data/profiles/ committed profiles      data/raw/ — gitignored biometric data
reports/       gitignored lab output   docs/     — specs and thesis
```

The two-package split is a real boundary, not folders. `@pie/core` must stay
browser-safe because four apps bundle it, so lint fails on a `node:` import
there, on an app importing `@pie/lab`, and on `Math.random()` anywhere in the
library. An agent runtime gets no exemption: a model client is Node-side, and a
challenge app importing one would make the target depend on the thing being
measured.

All four apps are served from **one origin** so `LocalSliderAdapter`'s default
target stays `http://localhost:3000/target` — the lab does not know or care
that the target is React.

## What a run produces

`npm run lab` writes `reports/report.html`: pass/fail rates with Wilson
intervals, the detector's score distribution, discriminator ROC AUC with
cross-validation error bars, a ranked table of **which feature gives the
generator away**, delivery-fidelity figures, and human-versus-synthetic overlays
of path, `v(t)`, `a(t)` and `κ(s)` on shared axes.

The primary output is a *measurement*, not a pass/fail trophy.

---

## Experiment 01 — PIE, the motor layer

Can synthesised pointer motion, drawn from a fitted human distribution, survive
a behavioural detector? PIE captures the statistical signature of a human
gesture, fits a model, and synthesises **fresh** gestures whose measured
statistics match the source.

**No record-and-replay.** Any output that reproduces a captured sequence is a
failed output — the claim under test is that a *draw from a fitted distribution*
is indistinguishable, and replay would prove nothing about that.

Design: [`docs/my-specs/01-parametric-imitation-engine/spec.md`](docs/my-specs/01-parametric-imitation-engine/spec.md).

### Results

Against the bundled local slider target, on the reference profile:

| Measurement | Result |
| --- | --- |
| Round-trip (§6.7), 9 fit targets on held-out seeds | worst residual **0.124σ** (bound: 0.25σ) |
| Delivery fidelity (§8.5), raw CDP dispatch | **12/12** within tolerance, median peak-velocity error **0.1%** |
| Negative control (§8.5) | AUC **1.000** — the lab detects an obvious robot |
| Discriminator vs held-out "human" | GBT AUC **0.943 ± 0.017**, logistic **0.882 ± 0.048** |
| Detector verdicts | PIE 12/12 pass; negative control 0/5 pass |

Against the tile target, through the identical harness: PIE 6/6 pass (score
&le; 0.02), naive control 0/6 (0.78&ndash;0.86), **18/18** delivery checks in
tolerance &mdash; three gestures per trial, each verified separately.

**The reference profile is not fitted from a human.** `npm run bootstrap` uses a
sigma-lognormal stand-in (`packages/core/src/capture/synthetic-human.ts`),
deliberately built on a *different* motor model from the generator so the round
trip is a real test rather than `a === a`. Every profile it produces is stamped
`metadata.source = "synthetic-fixture"` and every report says so in a banner.

### What the numbers mean for CAPTCHA design

This is what the thesis argues from, and it is not the flattering reading.

- **Passing a detector and being indistinguishable are different things.** PIE
  passes the bundled detector 12/12 while a discriminator separates it from the
  reference population at **AUC 0.943**. A threshold detector returning "human"
  is not evidence that no signal exists — only that *this* detector's thresholds
  do not use the signal that is there. A CAPTCHA that scores rather than
  thresholds gets that 0.94 for free.
- **No single feature dominates** — the best solo feature reaches only 0.69. The
  discriminating power is distributed, which argues against defences built on one
  hand-picked statistic and in favour of joint models.
- **The negative control is the load-bearing number.** A straight line at
  constant velocity scores AUC 1.000. A pipeline that cannot produce that is not
  measuring anything, and every reassuring figure it emits is worthless.
- **Delivery fidelity is a separate axis from realism.** 12/12 within tolerance
  says the browser received what the model asked for. It says nothing about
  whether the model asked for something human.

## Fitting a real profile

```bash
npm run serve                 # drag at /capture until you have 20+ traces, export
cp ~/Downloads/capture-*.traces.json data/raw/
npm run fit                   # -> data/profiles/<uuid>.json
npm run calibrate <uuid>      # -> <uuid>.calibrated.json, with a held-out round trip
```

Human capture is biometric collection. Everyone recorded knows what is being
recorded and what it is for, raw traces never leave the machine, and only fitted
profiles are committed.

## Definitions of Done

Build order is strictly sequential and each phase's DoD is a test file:

| Phase | Spec | Test |
| --- | --- | --- |
| 1 analyser | §4.3 | `packages/core/test/kinematics.spec.ts` |
| 2 capture | §5.4 | `packages/lab/test/fit.spec.ts` |
| 3 engine | §6.7 | `packages/core/test/generate.spec.ts` |
| 4 lab | §8.5 | `packages/lab/test/lab.e2e.spec.ts` |
| 5 driver | §9.1 | `packages/lab/test/lab.e2e.spec.ts` |
| multi-target | §8.1 | `packages/lab/test/lab.e2e.spec.ts` |
| slider detector | — | `apps/target-slider/src/detector.spec.ts` |

The detector gets its own tests because extracting it from a `<script>` tag into
a module made that possible: its thresholds are now checked against known-shaped
input directly rather than only through a browser and a trial run.
`apps/target-tiles` has no equivalent spec yet — a known gap.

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

Stated here because a limitation named by the author is cheap, and the same
limitation found by a reviewer is not.

**Of the instrument:**

- **`noise.tremor_hz` is measured but unused by Stage D.** §6.5 specifies white
  per-sample tremor, which does not reproduce a narrowband peak. Passing
  `tremorMode: 'narrowband'` drives an oscillator at the profile's measured
  frequency instead and lowers discriminator AUC from **0.943 to 0.884** — a
  concrete example of the lab doing its job.
- **No Fitts's law.** `duration_ms` is a single distribution with no dependence
  on distance, so an 800 px drag takes the same ~560 ms as a 260 px one and
  reaches 3000 px/s. Shape transfers across scale (path efficiency stays inside
  the profile band); absolute timing does not.
- **The bundled detectors are deliberately simple** so their findings are about
  behaviour rather than an opaque model. Their thresholds sit at roughly the 2nd
  percentile of the stand-in's traffic.

**Of the research claim:**

- **No human reference population yet.** Every number above is measured against a
  synthetic stand-in. It is a genuine round trip — the stand-in uses a different
  motor model from the generator — but it is not evidence about humans, and no
  figure derived from it may be described as one.
- **Two challenge shapes is not a survey.** Findings cover "one drag" and "a
  click sequence" on targets built here. They say nothing yet about audio,
  text-recognition, or invisible risk-scoring challenges.
- **The detectors are ones we wrote.** A detector built to be measured is easier
  to measure than one built to resist. Vendor-demo runs, under the protocol in
  the ethics rules, are what would begin to close that gap.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `PIE_TARGET` | `slider` | Which registered adapter to run: `slider`, `tiles`. |
| `PIE_TARGET_URL` | `http://localhost:3000` | Lab target. Warns if not localhost. |
| `PIE_TRIALS` | `30` | Trials per lab run. |
| `PIE_CDP` | `1` | `0` to dispatch via `page.mouse` instead. |
| `PIE_HEADLESS` | `1` | `0` to watch the browser. |
| `PIE_PORT` | `3000` | Server port for `scripts/serve.ts`. |
| `PIE_OUT_DIR` | `reports` | Where the lab writes its report and trial log. |

## Adding to the repo

**A new library.** `packages/<name>/` with a `package.json` naming it
`@pie/<name>` and an `exports` map pointing at TypeScript source — these are
internal packages, so there is no build step and no `dist/` to keep in sync.
Decide first which side of the boundary it is on: if an app will ever import it,
it may not touch `node:*`, and the lint rule in `eslint.config.js` should be
extended to enforce that.

**A new app.** `apps/<name>/` with Vite, `base: '/<route>/'` and
`optimizeDeps.exclude: ['@pie/core']` (the workspace package is TS source, so
Vite must transform rather than pre-bundle it). Then add it to the `APPS` table
in `scripts/serve.ts` so it is served from the shared origin. Depend on
`@pie/core`; `@pie/lab` is Node-only and lint will stop you. A challenge app also
gets **its own** detector — two targets behind one detector is one target
measured twice.

**A new CAPTCHA to test.** Write a `TargetAdapter` in
`packages/lab/src/adapter.ts` and register it in `ADAPTERS`. Nothing in the
runner, driver, discriminator or report changes — `PIE_TARGET=<name> npm run lab`
picks it up. The adapter's whole job is:

```ts
plan(page): Promise<GestureStep[]>   // the gestures that solve it, resolved
readVerdict(page): Promise<Verdict>  // pass | fail | undetermined
readScore?(page)                     // the raw detector score, if exposed
```

A plan is a list of `move` / `click` / `drag` steps, so a slider is one drag, a
tile grid is several clicks, and a puzzle-piece challenge is a drag with a
`grabBox`. The runner records and verifies **each gesture separately**, so a
three-click plan produces three delivery-fidelity rows, not one.

Declare the gesture kinds your target uses in `gestures`. The lab checks it has
a calibrated profile for each; where one is missing it falls back and says so in
the report rather than pretending a drag profile describes a click.

All of these are picked up automatically by `npm install`, `npm run build:apps`,
`npm run lint`, `npm run typecheck` and the root vitest config — the workspace
globs are `packages/*` and `apps/*`, so nothing needs registering by hand.
