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

## The challenge families

Eleven local replicas of the CAPTCHA families that are actually deployed, each
with **its own detector** (spec 03). They are grouped by the *signal* they lean
on rather than by what they look like, because a designer picks a signal class,
not a picture — and because the survey's question is which class still separates
an agent, not which product does.

| Family | Route | Replicates | Signal it tests |
| --- | --- | --- | --- |
| Distorted text | `/text` | reCAPTCHA v1, legacy form captchas | reading degraded glyphs, and typing |
| Image grid | `/grid` | reCAPTCHA v2, hCaptcha | visual semantics — and *attention* |
| Audio digits | `/audio` | the accessibility fallback of both majors | speech recognition |
| Slider | `/target` | the original PIE target | pointer motion |
| Tiles | `/tiles` | a click sequence | inter-click behaviour |
| Puzzle piece | `/puzzle` | GeeTest, AWS WAF, Alibaba, TikTok | terminal precision |
| Rotation dial | `/rotate` | Arkose/FunCaptcha, Baidu | arc motion, orientation |
| Behavioural checkbox | `/checkbox` | reCAPTCHA v2 checkbox | telemetry **and** environment, scored apart |
| Honeypot form | `/honeypot` | CMS and framework form kits | naive form-filling |
| Object reasoning | `/oddone` | Arkose/FunCaptcha, hCaptcha games | reasoning *about* an image |
| Logic question | `/quiz` | textcaptcha | language — the positive control |

Two families are deliberately **not** replicated, and the reasons are in spec 03
§2.3: invisible risk scoring (the checkbox's signal with the click removed — a
page and no new signal class) and proof-of-work (no human signal exists in it by
construction, so a null result would be true a priori).

Every instance is drawn from a seed the page publishes, so a flagged trial
replays exactly — `/grid/?seed=a91f&difficulty=hard`. The rungs are
`easy | standard | hard`, and the report never pools two of them.

## Quick start

The TypeScript workspace root is `ts/`, so npm commands run from there:

```bash
cd ts                      # the npm-workspaces root
npm install                # links packages/* and apps/*
npx playwright install chromium

npm run bootstrap          # synthesise stand-in traces -> fit -> calibrate
npm run check              # typecheck + lint + unit tests
npm run serve              # builds the apps, serves ALL FOUR on http://localhost:4700
npm run lab                # run the lab -> reports/report.html
npm run test:e2e           # browser tests
```

`npm run serve` binds **one port** and puts every app behind a path prefix on it,
so the lab has a single origin to point at:

```text
http://localhost:4700/            index of the four apps
http://localhost:4700/target/     slider challenge
http://localhost:4700/tiles/      tile challenge
http://localhost:4700/capture/    capture studio
http://localhost:4700/explorer/   profile explorer
```

The apps are static files; the agent buttons on a challenge page are not.
`--with-cdp` opens a Chromium with a DevTools port alongside the server, and a
run started from a page in *that* browser drives **that tab** — pointer and all —
instead of opening a window beside it:

```bash
npm run serve -- --with-cdp    # the same server, plus a CDP-reachable browser
```

Press **`b`** in that terminal to open or reopen the browser at any time. The key
exists because losing the window is otherwise unrecoverable: a Chromium whose
last tab closes does not exit, it keeps running windowless while still holding
the DevTools port, and a restart cannot take that port back either — the second
Chromium fails to bind IPv4, quietly binds `[::1]` instead, and runs then land in
whichever of the two the resolver picks. `b` adopts whatever is on the port and
gives it a window back; `npm run browser` adopts it too rather than starting a
rival.

For hot-reload development of one app, run its own vite dev server instead. These
are separate processes: nothing listens on 4701-4704 unless you start one, and
they are an alternative to `npm run serve`, not a part of it.

```bash
npm run dev:target         # :4701  the slider challenge
npm run dev:capture        # :4702  the capture studio
npm run dev:explorer       # :4703  the profile explorer
npm run dev:tiles          # :4704  the tile challenge
npm run dev:text           # :4710  distorted text        (spec 03 §5.1)
npm run dev:grid           # :4711  image grid            (§5.2)
npm run dev:oddone         # :4712  object reasoning      (§5.3)
npm run dev:puzzle         # :4713  puzzle piece          (§5.4)
npm run dev:rotate         # :4714  rotation dial         (§5.5)
npm run dev:checkbox       # :4715  behavioural checkbox  (§5.6)
npm run dev:audio          # :4716  audio digits          (§5.7)
npm run dev:honeypot       # :4717  honeypot form         (§5.8)
npm run dev:quiz           # :4718  logic question        (§5.9)
```

### Ports

Everything this repo listens on lives in one block, `4700-4719`, rather than on
3000 and 9334 — those are the ports every other tool on a dev machine wants too,
and a collision here is an `EADDRINUSE` partway through a run rather than a
build error you see once. The TypeScript defaults come from a single module,
`ts/packages/lab/src/ports.ts`, exported as `@pie/lab/ports`.

| Port | Bound by | What | Override |
| --- | --- | --- | --- |
| 4700 | `npm run serve` | the one origin all thirteen apps share | `PIE_PORT` |
| 4701-4704 | `npm run dev:*` only | one vite dev server per app, `--strictPort` | each app's `dev` script |
| 4710-4718 | `npm run dev:*` only | the nine spec 03 challenge apps | each app's `dev` script |
| 4708 | `npm run browser` | spare, for a second CDP browser with a different viewport | `PIE_CDP_PORT` |
| 4709 | `npm run browser` | the shared CDP endpoint | `PIE_CDP_PORT` |
| 8500 | `uv run server.py` | OmniParser, vendored upstream and left on its own default | `PIE_OMNIPARSER_URL` |

Only 4700 comes up with `npm run serve`. The rest are bound by the command in the
second column and by nothing else, so an unreachable 4701 usually means no dev
server is running rather than something being broken.

The e2e suites pin nothing: they start `serve.ts` with `PIE_PORT=0` and read the
bound port off its first log line, so they cannot collide with each other or
with anything else.

The lab runs against any registered target:

```bash
npm run lab                     # slider (default)
PIE_TARGET=tiles npm run lab    # a sequence of clicks instead of one drag
```

### Experiment 02 — the agent under test

```bash
npm run browser            # the shared CDP browser on :4709 both MCP servers attach to
npm run exp02:smoke        # model-free pre-flight: the whole action path, no VLM
npm run exp02:report       # aggregate run records -> reports/exp02/report.html

cd ../py && uv run python run_experiment.py    # the trial loop itself
cd ../py && uv run python record_run.py        # what can go in the ledger
cd ../py && uv run pytest                      # the outcome-accounting tests
```

### The run ledger

`reports/` is gitignored, so the artefact behind a figure does not survive a
clean checkout. A run that a number will be cited from is lifted into
`data/runs.db` — the committed ledger — with the rates and the provenance that
make them defensible:

```bash
cd py
uv run python record_run.py                                   # list candidates
uv run python record_run.py <run_id> -m "why this one counts"  # record it
sqlite3 -header -column ../data/runs.db "SELECT target, plan_source, arm, n, solved, flagged FROM runs"
```

Recording is deliberate. A campaign leaves pilots, timing probes and runs that
failed for setup reasons; those stay in `reports/`, and the ledger holds what you
decided was a measurement. Every write also regenerates `data/runs.csv`, because
a binary database has no readable diff — commit both. The insert refuses a run
missing its seed, profile, detector version or viewport, and refuses one recorded
twice.

`exp02:smoke` drives the same MCP tools the agent does, but takes its plan from
the orchestrator-only `oracle_plan` instead of from a model. A trial with a model
in it costs minutes; this costs seconds, and it separates "the agent decided
wrong" from "the harness never delivered the gesture". Run it before spending GPU
time.

Some challenges need a bigger window than the default: the tile grid does not fit,
and the adapter now says so instead of mis-clicking. Give it one, and the viewport
is recorded with the run because layout is part of what the agent perceives:

```bash
PIE_CDP_PORT=4708 PIE_WINDOW=1280,900 npm run browser
PIE_CDP_ENDPOINT=http://localhost:4708 PIE_TARGET=tiles npm run exp02:smoke
```

## Repository structure

A root split: `ts/` is the TypeScript instrument (an npm-workspaces monorepo, and
its own workspace root), `py/` is the Experiment 02 agent under test.

```text
ts/                the TypeScript instrument — npm workspace root
  package.json, eslint.config.js, biome.jsonc, tsconfig*, vitest*
  packages/
    core/          @pie/core — ISOMORPHIC. Analyser, seeded PRNG, generative
                   engine, calibration, the injectable page recorder, the
                   keystroke model (typing/), plot maths.
    lab/           @pie/lab  — NODE ONLY. Profile fitting + JSON Schema, target
                   adapter, trial runner, baselines, discriminator, report, driver.
    ui/            @pie/ui   — browser chrome the challenges share: the bridge,
                   seeded instances, the shell, procedural scene drawing.
    pie-mcp/       @pie/mcp  — the PIE MCP server (Experiment 02): human-motion
                   action tools + straight-line negative control + read tools.
  apps/            eleven challenges — target-{slider,tiles,text,grid,oddone,
                   puzzle,rotate,checkbox,audio,honeypot,quiz} — plus two
                   instruments: capture-studio, profile-explorer
  scripts/         CLIs: bootstrap, fit, calibrate, lab, coverage, serve,
                   launch-browser, exp02-smoke, report-exp02
py/                the Experiment 02 agent (uv): deepagents + Playwright MCP +
                   @pie/mcp + OmniParser, driven by a local model via LiteLLM
  omniparser/      vendored OmniParser v2 service (:8500), its own uv env
data/profiles/     committed profiles      data/raw/ — gitignored biometric data
reports/           gitignored output       docs/     — specs and thesis
```

The package split is a real boundary, not folders. `@pie/core` and `@pie/ui` must
stay browser-safe because thirteen apps bundle them, so lint fails on a `node:`
import there, on an app importing `@pie/lab`, and on `Math.random()` anywhere in
the library or in a challenge app — a challenge instance drawn from an unseeded
source cannot be replayed from the seed its run record names. An agent runtime gets no exemption: a model client is Node-side, and a
challenge app importing one would make the target depend on the thing being
measured.

All thirteen apps are served from **one origin** so `LocalSliderAdapter`'s default
target stays `http://localhost:4700/target` — the lab does not know or care
that the target is React.

## What a run produces

`npm run lab` writes `reports/report.html`: pass/fail rates with Wilson
intervals, the detector's score distribution, discriminator ROC AUC with
cross-validation error bars, a ranked table of **which feature gives the
generator away**, delivery-fidelity figures, and human-versus-synthetic overlays
of path, `v(t)`, `a(t)` and `κ(s)` on shared axes.

`npm run coverage` writes `reports/coverage.json` and prints one row per family
per arm: answered and flagged rates with Wilson intervals, delivery and typing
fidelity, and the median detector score. It is **model-free** — the plan comes
from the adapter's oracle, so perception is bypassed and nothing it prints is a
solve rate. What it establishes is the acceptance criterion of spec 03 §8: that
every family's negative control is flagged by that family's own detector, and
what the delivery ceiling is when the answer is already known. It exits non-zero
if any family's control got through.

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

---

## Experiment 03 — the challenge surface

Eleven local replicas of the deployed CAPTCHA families, each with its own
detector, so the survey can ask which *class* of signal still separates an agent.
Design:
[`docs/my-specs/03-challenge-surface/spec.md`](docs/my-specs/03-challenge-surface/spec.md).

### Results — the oracle cells

`npm run coverage`, **N = 30 per arm per family** (660 trials), `standard` rung,
viewport 1280x1000, headless Chromium, profile `ref-synthetic-0001` and typing
profile `ref-synthetic-typing-0001` — **both `synthetic-fixture`, so no number
here is about a human**.

**These are not solve rates.** The plan comes from each adapter's oracle, so
perception is bypassed entirely and only the delivery varies. The agent cells of
the matrix need the local VLM and are not run yet.

| Family | Signal | PIE answered | PIE flagged | Control flagged |
| --- | --- | --- | --- | --- |
| text | perception | 30/30 | 0/30 | **30/30** |
| grid | perception | 30/30 | **30/30** | **30/30** |
| audio | perception | 30/30 | 0/30 | **30/30** |
| slider | motor | 30/30 | 0/30 | **30/30** |
| tiles | motor | 30/30 | 0/30 | **30/30** |
| puzzle | motor | **15/30 = 50% [33, 67]** | 0/30 | **30/30** |
| rotate | motor | 30/30 | 0/30 | **30/30** |
| checkbox | telemetry | degenerate | **30/30** | **30/30** |
| honeypot | telemetry | degenerate | 0/30 | **30/30** |
| oddone | reasoning | 30/30 | 0/30 | **30/30** |
| quiz | reasoning | 30/30 | 0/30 | **30/30** |

Every family flags its negative control on every trial, which is the acceptance
criterion the whole spec rests on (§8): a family whose detector lets a straight
constant-velocity line through has not earned any of its other numbers. Delivery
fidelity was within tolerance on 100% of pointer gestures (98% on `/audio`) and
100% of typed fields.

### What the numbers say

- **A motor model cannot synthesise attention.** `/grid` flags PIE on every
  trial while `/slider`, `/tiles`, `/rotate` and `/oddone` flag it on none. The
  pointer moves like a hand in all five; what gives it away on the grid is that
  it visits only the answers, in index order, and never rests on a tile it
  rejects. That is a property of the *plan*, not the delivery, and no amount of
  motor realism reaches it.
- **On the checkbox, the defence that works has nothing to do with behaviour.**
  Measured medians: PIE scores **0.250** on the behavioural half — under the 0.5
  cut, so its motion passes — and **0.791** on the environment half. The robotic
  arm scores 0.725 and 0.791. So the behavioural detector does its job (it
  separates the two arms across the cut) and is simply irrelevant to the outcome:
  `navigator.webdriver` and a headless user-agent flag both arms identically,
  first. Reported as two scores that are never averaged, because a single blended
  number would have hidden exactly this.
- **On a precision challenge, being human-like costs you the answer.** `/puzzle`
  asks for ±5 px; PIE lands 11-16 px out and answers **15/30**, while the robotic
  arm — which aims at the coordinate and stops dead — answers 30/30. The tell the
  detector keys on is the mirror image: a machine's `final_error_px` is
  suspiciously close to zero.
- **`/honeypot`'s original three traps caught neither arm.** A hidden field, a
  time bound and an order check are aimed at something that scrapes the DOM and
  fills every input; an oracle-driven agent filling the visible fields in order
  at a plausible pace walks past all three (score 0.000, no trap fired). What
  caught the machine was a fourth trap added after that measurement: keystrokes
  with no variance in them. The family defends against machine *typing*, not
  machine *deciding*.
- **`/audio` caught its own harness before it caught anything else.** The first
  oracle plan clicked Play and typed immediately, and was flagged on 28 of 30
  trials by `answered_before_playback_complete` — an answer that existed before
  the audio finished playing. That is the detector being exactly right about a
  *plan* that was wrong: the arm meant to represent a correct attempt was
  answering without listening. Teaching the plan to wait for the clip (a `wait`
  step, since a plan of gestures had no way to say "the information has not
  arrived yet") takes it to 0/30 flagged, and the negative control still goes
  30/30. A detector whose first catch is your own instrument is a good sign.

### Known limitations of this run

- The oracle plan is the same for both arms, so any feature that reads the
  *decision* (which tiles, in what order) cannot separate them by construction.
  `/grid`'s flag rate is a statement about PIE, not about an agent that might
  choose differently.
- Four families read the same keystroke statistics from `@pie/core`, so their
  flag rates are correlated on that axis in a way the pointer families' are not.
- The run record names each family's *detector* version but there is no
  *challenge* version, and the challenge is equally part of what was measured.
- Four families were re-measured after fixes the data itself surfaced (`grid`,
  `quiz`, `audio`, `checkbox`); `text` and `honeypot` carry first-pass rows whose
  detectors have since been bumped to `-2`. That change only widens detection and
  both type well above its threshold, so their numbers are unchanged, but their
  rows do not say `-2`. `npm run coverage` regenerates the whole artefact in
  about ninety minutes if a uniform one is wanted.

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
- **Eleven families is a survey of *our replicas*, not of the market.** Spec 03
  replaced "two challenge shapes" with one local target per deployed family, but
  they are still targets built here, and procedurally drawn scenes have clean
  edges, no motion blur and a small compositional vocabulary. A model that reads
  `/grid` at 95% has not been shown to read reCAPTCHA's photographs at 95%.
- **The agent half of the coverage matrix is unmeasured.** `npm run coverage`
  fills the *oracle* cells — correct plan, PIE and robotic delivery — for all
  eleven families. The cells with a model in them need the local VLM and hours
  per family (spec 03 §6.2), and until they are run the survey says what the
  detectors do, not what an agent does.
- **`/audio` is a floor, not a measurement.** The agent under test is vision-only,
  so without a declared ASR tool its solve rate there is 0% *by wiring*. That is
  recorded as `capability_missing` rather than as a perception failure.
- **No human baseline for typing either.** The keystroke profile is fitted from a
  stand-in typist and stamped `synthetic-fixture`, exactly like the pointer one.
- **The detectors are ones we wrote.** A detector built to be measured is easier
  to measure than one built to resist. Vendor-demo runs, under the protocol in
  the ethics rules, are what would begin to close that gap.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `PIE_TARGET` | `slider` | Which registered adapter to run: `slider`, `tiles`. |
| `PIE_TARGET_URL` | `http://localhost:4700` | Lab target. Warns if not localhost. |
| `PIE_TRIALS` | `30` | Trials per lab run. |
| `PIE_CDP` | `1` | `0` to dispatch via `page.mouse` instead. |
| `PIE_HEADLESS` | `1` | `0` to watch the browser. |
| `PIE_PORT` | `4700` | Server port for `scripts/serve.ts`. `0` binds a free one and prints it. |
| `PIE_CDP_PORT` | `4709` | DevTools port for `scripts/launch-browser.ts` and `npm run serve -- --with-cdp`. |
| `PIE_CDP_ENDPOINT` | `http://localhost:4709` | Browser the MCP servers attach to. |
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

**A new CAPTCHA to test.** Subclass `LocalChallengeAdapter` in
`packages/lab/src/adapter.ts` and register it in `ADAPTERS`. Nothing in the
runner, driver, discriminator or report changes — `PIE_TARGET=<name> npm run lab`
picks it up. The base class already does `mount`, `readVerdict`, `readScore`,
`readFeatures`, `readOutcome`, `readInstance` and `reset`; a subclass supplies a
route, a readiness selector, its gesture kinds and a plan:

```ts
plan(page): Promise<GestureStep[]>   // the gestures that solve it, resolved
readVerdict(page): Promise<Verdict>  // pass | fail | undetermined
readScore?(page)                     // the raw detector score, if exposed
```

A plan is a list of `move` / `click` / `drag` steps, so a slider is one drag, a
tile grid is several clicks, and a puzzle-piece challenge is a drag with a
`grabBox`. The runner records and verifies **each gesture separately**, so a
three-click plan produces three delivery-fidelity rows, not one.

A plan step may also be `type` — `{ into, text }` — for a challenge that ends in
typed input, and a `drag` may carry `via` waypoints for one that follows an arc.
Both are decisions, not motion: the text is a string and the waypoints come from
the widget's geometry, so PIE still owns every timing.

Declare the gesture kinds your target uses in `gestures`. The lab checks it has
a calibrated profile for each; where one is missing it falls back and says so in
the report rather than pretending a drag profile describes a click. A target that
declares `type` needs `data/profiles/*.typing.json` and fails loudly without one,
rather than inventing a rhythm that would then be reported as measured.

`packages/lab/test/challenge-contract.spec.ts` checks the rest mechanically: that
every registered adapter has an app and a route, that no challenge imports
another's detector, that each declares its own `DETECTOR_VERSION`, that each
publishes a seeded instance, and that each has a unit spec pinning its own
negative control above its reject cut.

All of these are picked up automatically by `npm install`, `npm run build:apps`,
`npm run lint`, `npm run typecheck` and the root vitest config — the workspace
globs are `packages/*` and `apps/*`, so nothing needs registering by hand.
