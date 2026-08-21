# 01 — Parametric Imitation Engine (PIE) Specification

**Status:** Implementation Master Guide
**Schema version:** 2.0
**Target:** Synthesize statistically human-like pointer motion, in order to red-team a behavioral CAPTCHA the operator owns.

---

## 0. Scope & Authorization

PIE is an **adversarial test harness for a detector you control**. The deliverable is not "a path that passes a challenge" — it is a *measurement* of which behavioral features your own detector separates and which it does not.

- Targets must be systems you own or are explicitly authorized to test. The lab (Phase 4) takes a target URL from config and **must default to `localhost`**; no third-party endpoint is hardcoded anywhere in the repo.
- The primary output of a lab run is a **detector report** (which features discriminated, at what threshold), not a pass/fail trophy.
- Captured human motion is biometric data. Store profiles, not raw traces, outside of `data/raw/` — and keep `data/raw/` gitignored.

---

## 1. Engineering Objective

Capture the **statistical signature** of a human pointer gesture, and use that signature to synthesize **new, non-deterministic** gestures whose measured statistics match the source distribution.

**CRITICAL CONSTRAINT — no record-and-replay.** Any output that reproduces a captured sequence is a failure. The output must be a fresh realization of a fitted model.

**CRITICAL CONSTRAINT — closed loop.** Every phase that produces motion must feed that motion back through the *same* analyzer used at capture time and assert on the result. A generator that is never measured is not a generator, it is a random walk.

---

## 2. Stack & Repository Layout

TypeScript throughout, single package, pnpm workspace not required.

Rationale for one language: capture runs in the page, analysis runs in Node, and **capture and validation must use bit-identical kinematics code**. Splitting them across languages guarantees the two implementations drift and the round-trip test silently passes against the wrong baseline.

| Concern | Choice |
| --- | --- |
| Language | TypeScript (ES2022, `strict: true`) |
| Runtime | Node ≥ 20 |
| Browser automation | Playwright |
| Test runner | Vitest |
| Plotting (Phase 4) | Static HTML + inline SVG, no chart lib |
| PRNG | PCG32, implemented in-repo (see §7) |

```
src/
  kinematics/       # SHARED. Used by capture, generator, validator. No I/O.
    resample.ts     #   uniform-grid resampling (PCHIP)
    savgol.ts       #   Savitzky-Golay smoothing + derivatives
    features.ts     #   v / a / j / curvature / submovements / pauses
    stats.ts        #   mu, sigma, percentiles, histogram
  capture/
    recorder.ts     #   injected page script -> RawTrace
    fit.ts          #   RawTrace[] -> KinematicProfile
  core/
    prng.ts         #   PCG32 + gaussian
    geometry.ts     #   bezier, arc-length LUT, drift
    timing.ts       #   submovement velocity profile
    emit.ts         #   sampling, tremor, quantization
    calibrate.ts    #   profile -> CalibratedProfile
    generate.ts     #   CalibratedProfile -> Manifest
  lab/
    adapter.ts      #   TargetAdapter interface
    runner.ts       #   trial loop
    report.ts       #   detector report + SVG plots
    discriminator.ts#   human-vs-synthetic classifier
  driver/
    pie-driver.ts   #   PIEDriver public API
data/
  raw/              # gitignored — raw human traces
  profiles/         # committed — fitted profiles
test/
```

---

## 3. Canonical Types

These are the contracts between phases. Define them once, in `src/types.ts`.

```ts
/** A single observed pointer sample. x,y in CSS px (float). t in ms, page-relative, monotonic. */
type Sample = { x: number; y: number; t: number };

/** What the page recorder produces. */
type RawTrace = {
  samples: Sample[];
  meta: {
    device_hint: 'mouse' | 'trackpad' | 'touch' | 'unknown';
    viewport: { w: number; h: number };
    dpr: number;
    coalesced_events_used: boolean;
    pointer_type: string;      // event.pointerType
    gesture: 'drag' | 'move' | 'click';
  };
};

/** What the generator produces and the driver executes. */
type Manifest = {
  samples: Sample[];           // t strictly increasing, t[0] === 0
  seed: string;                // hex, reproduces this exact manifest
  profile_id: string;
  gesture: 'drag' | 'move' | 'click';
};
```

**Units are fixed and non-negotiable**, because mixing them is the single most common source of "the numbers look insane" bugs:

| Quantity | Unit |
| --- | --- |
| position | CSS px (float, sub-pixel) |
| time | ms |
| velocity | px/s |
| tangential acceleration | px/s² |
| jerk | px/s³ |
| curvature | 1/px |

Timestamps are ms; **all derivatives are reported per second.** Convert once, at the analyzer boundary.

---

## 4. Phase 1 — Kinematic Analyzer (`src/kinematics/`)

Build this **first and alone.** Everything else depends on it, and if it is wrong, every downstream measurement is wrong in a way that looks plausible.

### 4.1 Why raw finite differences are not acceptable

Pointer events are unevenly spaced and quantized to integer device deltas. `Δv/Δt` on raw samples is dominated by quantization noise; the third derivative is essentially pure noise. The analyzer must resample and filter before differentiating.

### 4.2 Pipeline

1. **Deduplicate & sort.** Drop samples with `Δt <= 0`. Assert `t` strictly increasing afterward.
2. **Resample to a uniform grid.** `GRID_MS = 8` (125 Hz). Interpolate `x(t)` and `y(t)` with **PCHIP** (monotone cubic) — not natural cubic spline, which overshoots on the plateaus at movement start and end and invents acceleration that was never there.
3. **Smooth and differentiate with Savitzky–Golay** on the uniform grid. SG fits a local polynomial and reads derivatives from its coefficients, which is far better conditioned than differencing-then-smoothing.
   - velocity & tangential acceleration: `polyorder = 3`, `window = 9` (72 ms)
   - jerk: `polyorder = 5`, `window = 15` (120 ms) — a 3rd-order fit has constant third derivative over its window, so reusing the velocity filter for jerk yields a step function, not a signal.
4. **Derive features.**
   - `vx = SG(x, deriv=1)`, `vy = SG(y, deriv=1)`, both scaled to px/s
   - speed `v = hypot(vx, vy)`
   - tangential acceleration `a = d(v)/dt` — **signed scalar**, the quantity that describes the accelerate/decelerate shape. (The *magnitude* of the acceleration vector is a different number, always positive, and conflating the two is a common bug. Record the vector magnitude separately as `accel_mag` if you want it; do not fit against it.)
   - jerk `j = d(a)/dt`
   - curvature `κ = |x' y'' − y' x''| / (x'² + y'²)^{3/2}`, **undefined as v → 0** — gate on `v > V_MIN` and mark the rest `null`. (The original "change in angle between successive vectors" is scale-dependent and explodes during pauses.)
5. **Segment.** `V_MIN = 5` px/s.
   - *active* samples: `v > V_MIN`. All kinematic statistics are computed over active samples only, so that a long pre-click dwell does not drag `velocity.mu` toward zero.
   - *pauses*: maximal runs of `v <= V_MIN` with duration ≥ 40 ms.
6. **Submovements.** Local maxima of `v` over active samples with prominence ≥ `0.10 × v_peak` and separation ≥ 60 ms. Count them, and record the amplitude and onset of each.

### 4.3 Definition of Done — Phase 1

These are executable tests, not eyeballing. `test/kinematics.spec.ts`:

- [ ] **Analytic ground truth.** Feed a synthetic minimum-jerk trajectory (§6.2) with known closed-form `v_peak = 1.875·D/T`. The analyzer recovers `v_peak` within **2%** and `t_peak` within **3%** of `T/2`. *This calibrates the filter's own attenuation bias — without it you cannot tell analyzer error from generator error later.*
- [ ] **Constant-velocity input** yields `|a| < 1` px/s² everywhere in the interior.
- [ ] **Straight-line input** yields `κ < 1e-6` everywhere.
- [ ] **Circular arc of radius R** yields `κ = 1/R ± 2%`.
- [ ] **Noise robustness.** Adding `N(0, 0.5px)` per-sample noise to the min-jerk input changes recovered `v_peak` by < 5%.
- [ ] **Irregular sampling.** Randomly dropping 30% of samples changes recovered `v_peak` by < 5%.

---

## 5. Phase 2 — Capture & Profile Schema

### 5.1 Recorder

An injected page script (`src/capture/recorder.ts`) that records a gesture and returns a `RawTrace`.

- Listen to `pointermove` / `pointerdown` / `pointerup` on the target element.
- **Use `event.getCoalescedEvents()`.** The browser delivers at most one `pointermove` per animation frame (~60 Hz); the device polls at 125–1000 Hz. Without coalesced events you capture a frame-aligned decimation of the real gesture and your profile describes the compositor, not the human. Set `meta.coalesced_events_used` accordingly and warn loudly if the API is unavailable.
- Timestamps come from `event.timeStamp` (ms, `performance.now()` epoch). Normalize so `t[0] === 0`.
- Do not round coordinates. `clientX/clientY` are already integers on most mice, but trackpads and high-DPI report fractional values — preserve them.

### 5.2 Fitting

`fitProfile(traces: RawTrace[]): KinematicProfile`. Requires **≥ 20 traces** of the same gesture type; fitting a distribution to fewer produces a σ that is mostly sampling error. Emit a hard error below 20, a warning below 50.

Per-trace scalars (duration, peak velocity, path efficiency, …) are aggregated across traces. Per-sample quantities (velocity, curvature, …) are pooled across all active samples of all traces.

### 5.3 `KinematicProfile` schema

Every distribution is `{ mu, sigma }` unless noted. Every field carries its unit in the name or in `metadata.units`.

**The numeric values below are illustrative shape hints, not constants.** They exist so an implementer knows the expected order of magnitude and can write fixtures. Every one of them is produced by the fitter from real traces; hardcoding any of them into the generator is a bug.

```json
{
  "schema_version": "2.0",
  "metadata": {
    "profile_id": "uuid-v4",
    "captured_at": "ISO8601",
    "trace_count": 42,
    "gesture": "drag",
    "capture": {
      "device_hint": "mouse",
      "viewport": { "w": 1512, "h": 982 },
      "dpr": 2.0,
      "coalesced_events_used": true,
      "median_sample_interval_ms": 8.0
    },
    "units": {
      "length": "css_px", "time": "ms", "velocity": "px/s",
      "acceleration": "px/s^2", "jerk": "px/s^3", "curvature": "1/px"
    }
  },

  "geometry": {
    "_frame": "Chord-aligned. Origin at A, u = unit vector A->B, n = u rotated +90deg. Both components are FRACTIONS OF CHORD LENGTH |AB|, so the profile is scale-free and transfers between short and long drags.",
    "control_point_1": { "along": { "mu": 0.31, "sigma": 0.09 }, "perp": { "mu": 0.04, "sigma": 0.06 } },
    "control_point_2": { "along": { "mu": 0.68, "sigma": 0.09 }, "perp": { "mu": 0.02, "sigma": 0.05 } },
    "drift": { "amplitude_frac_chord": { "mu": 0.012, "sigma": 0.006 }, "n_harmonics": 3 },
    "path_efficiency": { "mu": 0.972, "sigma": 0.018 },
    "curvature_abs": { "mu": 0.0021, "sigma": 0.0019, "p95": 0.0061 },
    "overshoot_frac_chord": { "mu": 0.008, "sigma": 0.011 }
  },

  "timing": {
    "duration_ms": { "mu": 720.0, "sigma": 180.0 },
    "peak_velocity_px_s": { "mu": 1180.0, "sigma": 260.0 },
    "time_to_peak_frac": { "mu": 0.34, "sigma": 0.07 },
    "submovement_count": { "mu": 2.4, "sigma": 0.9 },
    "primary_amplitude_frac": { "mu": 0.88, "sigma": 0.07 },
    "corrective_onset_frac": { "mu": 0.62, "sigma": 0.11 },
    "sample_interval_ms": { "mu": 8.1, "sigma": 2.4, "min": 4.0, "max": 34.0 }
  },

  "kinematics": {
    "_note": "Pooled over active samples (v > 5 px/s) across all traces.",
    "velocity_px_s":          { "mu": 640.0, "sigma": 380.0, "p05": 40.0, "p50": 610.0, "p95": 1280.0 },
    "tangential_accel_px_s2": { "mu": -12.0, "sigma": 3400.0, "p05": -5900.0, "p95": 5400.0 },
    "jerk_px_s3":             { "mu": 0.0, "sigma": 96000.0, "_role": "DIAGNOSTIC ONLY — never a fit target, see 6.5" }
  },

  "noise": {
    "tremor_px": { "sigma": 0.28 },
    "tremor_hz": { "mu": 9.4, "sigma": 2.8 },
    "quantization": "integer_delta"
  },

  "pauses": {
    "velocity_threshold_px_s": 5.0,
    "count": { "mu": 0.6, "sigma": 0.8 },
    "duration_ms": { "mu": 95.0, "sigma": 60.0 }
  }
}
```

> **On `time_to_peak_frac ≈ 0.34`.** Human reaching is *not* a symmetric bell peaking at t = 0.5. The velocity profile rises fast and decays slowly — a ballistic primary submovement followed by corrective ones. A symmetric Gaussian bell is one of the easiest synthetic signatures to separate from human data, so the shape parameter is fit, not assumed. Do not hardcode 0.5.

### 5.4 Definition of Done — Phase 2

- [ ] Capture a 5-second slider drag and export a schema-valid profile.
- [ ] JSON Schema file at `schema/kinematic-profile.schema.json`; `fitProfile` output validates against it in CI.
- [ ] `metadata.capture.median_sample_interval_ms < 12` on a real mouse (proves coalesced events are actually being read; ~16.7 means you are frame-limited and the capture is wrong).
- [ ] Every field in the schema is populated by the fitter. No field exists that nothing measures.

---

## 6. Phase 3 — Generative Engine (`src/core/`)

### 6.1 The constraint conflict, and how it is resolved

A naive reading — "fit a Bezier, impose a bell velocity curve, sample velocities from the distribution, then add Gaussian noise to every point" — is **over-determined and self-defeating.** Noise added in the last step rewrites the velocity, acceleration and jerk constructed in the earlier steps. The emitted path's statistics then do not match the profile, and nothing notices.

PIE resolves this by ordering the stages so that **everything that perturbs the path happens before the kinematics are measured**, and by adding an explicit calibration step that closes the loop:

```
A. Geometry   — shape only, no time. Bezier + low-frequency drift.
B. Timing     — speed profile as a sum of submovements. Integrate to s(t).
C. Emission   — non-uniform sample instants. Evaluate P(s(t)).
D. Sensor     — high-frequency tremor + device quantization.
E. Calibrate  — measure the result with the Phase 1 analyzer; adjust
                free parameters until measured statistics match the profile.
```

Stage E runs **once per profile, offline**, producing a `CalibratedProfile`. Runtime generation is a single fast pass through A–D. The optimizer never runs in the hot path.

### 6.2 Stage A — Geometry

Given start `A` and end `B`: chord vector `AB`, length `L`, unit `û = AB/L`, perpendicular `n̂ = rot90(û)`.

Sample the four control-point coefficients from `geometry.control_point_{1,2}`:

```
C1 = A + L·(a1·û + b1·n̂)
C2 = A + L·(a2·û + b2·n̂)
```

Sign of `b1`, `b2`: flip both with probability 0.5 per gesture, so paths bow to either side. Keeping the sign fixed produces a population of paths that all curve the same way — an obvious signature.

Evaluate the cubic Bézier `P(t)` at 512 points and build an **arc-length lookup table** so `P(s)` can be queried by distance. Parameterizing by `t` instead of arc length silently couples geometry to speed: the Bézier's own `|dP/dt|` varies, and you end up with a velocity profile you did not choose.

**Drift.** Add a smooth perpendicular deviation as a function of normalized arc length `σ ∈ [0,1]`:

```
d(σ) = A_drift · Σ_{k=1..K} (1/k) · sin(2π·k·σ + φ_k),   φ_k ~ U(0, 2π)
```

with `K = geometry.drift.n_harmonics`, `A_drift = L · N(drift.amplitude_frac_chord)`. This is *part of the geometry*, so its curvature contribution is measured by the analyzer along with everything else. Do not add it later.

### 6.3 Stage B — Timing

Model speed as a sum of `N` minimum-jerk submovements. Submovement `k` has amplitude `D_k` (px), onset `t_k` (ms) and duration `T_k` (ms):

```
v_k(t) = (D_k / T_k) · 30 · τ²(1−τ)²,   τ = (t − t_k)/T_k ∈ [0,1],  else 0
v(t)   = Σ_k v_k(t)
```

Peak of a single kernel is `1.875·D_k/T_k` at `τ = 0.5` — that closed form is the ground truth for the Phase 1 analyzer test.

- `N ~ round(N(timing.submovement_count))`, clamped to `[1, 5]`.
- Primary: `D_1 = L_arc · N(timing.primary_amplitude_frac)`, `t_1 = 0`, `T_1 = total_duration · κ_T` (κ_T is a calibrated parameter, §6.6).
- Correctives `k ≥ 2`: onsets drawn around `timing.corrective_onset_frac · total_duration`, amplitudes splitting the remaining `L_arc − D_1`, durations shorter than `T_1`.

The staggered onsets are what produce the left-skewed profile and `time_to_peak_frac ≈ 0.34` — you get the human shape as a *consequence* of the model rather than by imposing it.

Integrate: `s(t) = ∫₀ᵗ v` by cumulative trapezoid on a 1 ms grid. Rescale so `s(T_total) = L_arc` exactly. Insert pauses by drawing from `pauses` and holding `s` constant for the drawn duration.

### 6.4 Stage C — Emission

Emit at non-uniform instants:

```
Δt_i ~ clamp(N(timing.sample_interval_ms.mu, .sigma), .min, .max)
t_{i+1} = t_i + Δt_i
```

Sample intervals are drawn **forward**, never by perturbing a fixed grid after the fact — perturbing already-assigned timestamps can reorder them and produce non-monotonic `t`, which the driver will then dispatch out of order. Assert `t` strictly increasing before returning.

At each `t_i`: `x_i, y_i = P(s(t_i)) + d(σ_i)·n̂`.

### 6.5 Stage D — Sensor model

- **Tremor.** Add `ε ~ N(0, noise.tremor_px.sigma)` per sample, independently in x and y. Keep `σ` small (~0.3 px); this represents physiological tremor and sensor noise, not path shape.
- **Quantization.** If `noise.quantization === 'integer_delta'`, round the *delta* between consecutive samples to integers and **carry the residual forward**:
  ```
  raw = target − emitted_prev + carry
  delta = round(raw);  carry = raw − delta
  ```
  Carrying the residual preserves sub-pixel intent across the gesture. Rounding absolute positions instead throws the fraction away every sample and produces a visible staircase.

  All internal math stays float. Quantization is the last operation before emission, and only in this mode.

**On jerk.** Do not fit against `jerk_px_s3`. At realistic sampling rates the third derivative of a quantized, tremor-laden signal is dominated by noise, and driving an optimizer with it will chase the sensor model rather than the motion. It is recorded as a diagnostic — useful for spotting gross breakage, worthless as a target.

### 6.6 Stage E — Calibration

Free parameters `θ`:

| Parameter | Effect |
| --- | --- |
| `κ_T` — primary submovement duration as a fraction of total | `time_to_peak_frac` |
| `κ_v` — global speed scale | `peak_velocity_px_s`, `velocity_px_s.mu` |
| `κ_drift` — drift amplitude multiplier | `curvature_abs`, `path_efficiency` |
| `κ_tremor` — tremor σ multiplier | `velocity_px_s.sigma`, high-freq content |
| `κ_corr` — corrective amplitude share | `submovement_count`, tail shape |

Loss, over `M = 200` generated gestures analyzed with the **Phase 1 analyzer**:

```
Loss(θ) = Σ_k w_k · ( (measured_k(θ) − target_k) / scale_k )²
```

where `target_k` comes from the profile and `scale_k` is that statistic's own σ (so every term is in units of standard deviations and the weights mean something). Fit targets: `duration_ms.mu`, `peak_velocity_px_s.mu`, `time_to_peak_frac.mu`, `velocity_px_s.{mu,sigma,p95}`, `path_efficiency.mu`, `curvature_abs.mu`, `submovement_count.mu`. Not jerk.

Optimize with Nelder–Mead, ≤ 60 iterations, from `θ = 1` for every multiplier. Use a **fixed PRNG seed sequence across iterations** so the loss surface is not stochastic — otherwise the optimizer is chasing sampling noise and will not converge.

Output `CalibratedProfile = KinematicProfile + { theta, loss, calibrated_at, generator_version }`. Persist to `data/profiles/<profile_id>.calibrated.json`.

### 6.7 Definition of Done — Phase 3

- [ ] `generateManifest(calibrated, A, B, seed): Manifest` returns `Sample[]` with strictly increasing `t`, `t[0] === 0`.
- [ ] **Round trip.** Generate 200 gestures, analyze them with the Phase 1 analyzer, compare to the source profile. Every fit target within **0.25σ** of its target value. *This is the test that says the engine works. Nothing else does.*
- [ ] **Uniqueness.** Two manifests from the same profile with different seeds have mean per-point separation > 2 px and discrete Fréchet distance > 5 px — while both still satisfy the round-trip bound.
- [ ] **Reproducibility.** Same seed → identical output, deep-equal. (Required for debugging; §7.)
- [ ] **Anti-guardrails**, as assertions over 200 generated paths:
  - `path_efficiency < 0.999` for every path (not a straight line)
  - `stddev(v) / mean(v) > 0.3` for every path (not constant velocity)
  - in `subpixel` mode, > 50% of coordinates have a non-zero fractional part
  - `t` strictly increasing, always
  - no two paths share an identical coordinate sequence
- [ ] **Scale invariance.** A profile fit on 200 px drags, applied to an 800 px drag, still satisfies `path_efficiency` and `curvature_abs` bounds — this is what the chord-fraction frame buys, and it should be tested rather than assumed.

---

## 7. Randomness

`Math.random()` cannot be seeded, which makes the reproducibility requirement unsatisfiable. Implement **PCG32** in `src/core/prng.ts`.

- One `Rng` instance per gesture, constructed from an explicit seed. The seed is recorded in the `Manifest`, so any generated gesture can be reproduced exactly from its manifest.
- Gaussians via Box–Muller from that same stream. Never mix in an unseeded source.
- Production seeds: `crypto.randomBytes(16)`. Test seeds: fixed constants.
- **Guardrail:** a lint rule banning `Math.random()` under `src/`. Two runs producing identical "random" noise means the seed was reused — one of the original spec's named failure modes, and only catchable if seeding is explicit everywhere.

---

## 8. Phase 4 — Red-Team Lab (`src/lab/`)

The lab answers one question: **which behavioral features does my detector actually use, and how far can synthetic motion be pushed before it fires?**

### 8.1 Target adapter

Your CAPTCHA is behind an interface, so the lab has no knowledge of any specific product:

```ts
interface TargetAdapter {
  readonly name: string;
  /** Navigate and wait for the challenge to be interactive. */
  mount(page: Page): Promise<void>;
  /** Bounding box of the element to be dragged/clicked. */
  getHandle(page: Page): Promise<{ x: number; y: number; w: number; h: number }>;
  /** Where the gesture should end. */
  getTarget(page: Page): Promise<{ x: number; y: number }>;
  /** Resolve the outcome. Must distinguish "failed" from "never resolved". */
  readVerdict(page: Page): Promise<'pass' | 'fail' | 'undetermined'>;
  /** Optional: if your detector exposes a raw score, surface it — it is far
   *  more informative than a binary verdict. */
  readScore?(page: Page): Promise<number | null>;
}
```

Ship exactly one adapter: `LocalSliderAdapter`, pointed at a config-supplied URL defaulting to `http://localhost:4700`.

### 8.2 Closed-loop delivery verification

**This is the part that most implementations get wrong.** The manifest specifies timestamps, but you do not control when the browser stamps the event:

- `page.mouse.move(x, y)` with default `steps` **interpolates linearly** between positions — it will insert its own straight-line points and destroy the path. Always pass `steps: 1` and drive every sample yourself.
- Each `page.mouse.move` is a CDP round trip with its own latency (typically 0.3–3 ms, occasionally much worse). Awaiting them in a loop means delivered intervals ≠ intended intervals.
- The page sees `event.timeStamp` from the **browser's** clock at dispatch, not your intended `t`.
- The browser may coalesce rapid moves before the page's listener runs.

Therefore the lab must **verify what actually arrived**:

1. Inject the Phase 2 recorder into the page before the gesture.
2. Execute the manifest via the driver.
3. Read back the `RawTrace` the page observed.
4. Analyze it with the Phase 1 analyzer and compare to the *intended* manifest.

Report `delivery_fidelity`: the round-trip statistics delta. If `peak_velocity` drifts more than 10% between intended and delivered, the transport is distorting the signal and the whole experiment is measuring Playwright, not your detector. If CDP latency proves too noisy, fall back to `Input.dispatchMouseEvent` over a raw CDP session with an explicit `timestamp` field.

### 8.3 Discriminator

The honest measure of "human-like" is not a human looking at a plot. Train a classifier on the feature vector:

- Dataset: held-out human traces vs. generated gestures, balanced, ≥ 200 each.
- Model: logistic regression **and** gradient-boosted trees, 5-fold CV.
- Metric: **ROC AUC**. 0.5 = indistinguishable to that feature set; 1.0 = trivially separable.
- Report **per-feature importance**. This is the actionable output: it tells you exactly which statistic gives the generator away, which is the same list of features your detector should be weighting.

An AUC of 0.5 means indistinguishable *to those features*, not "human". State that in the report so nobody over-reads it.

### 8.4 Trial runner & report

`runTrials(adapter, calibrated, n)` → for each trial: fresh context, generate, execute, verify delivery, read verdict/score. Emit `lab/report.html` containing:

- pass / fail / undetermined counts with Wilson confidence intervals
- detector score distribution, human vs. synthetic, if `readScore` exists
- discriminator AUC and per-feature importances
- delivery fidelity table
- SVG plots: x/y path overlay, v(t), a(t), κ(s) — synthetic overlaid on human, same axes

### 8.5 Definition of Done — Phase 4

- [ ] Analyzer, discriminator and trial runner all execute against `LocalSliderAdapter` end to end.
- [ ] `delivery_fidelity`: delivered vs. intended `peak_velocity` within 10%, `duration` within 5%.
- [ ] Discriminator AUC reported with CV error bars, plus a ranked feature-importance table.
- [ ] Report renders with human and synthetic overlaid on shared axes.
- [ ] A **negative control** passes: replace the generator with a linear constant-velocity path and confirm the discriminator scores AUC > 0.95 and the report flags it. A lab that cannot detect an obviously-robotic input is not measuring anything, and this catches a broken pipeline before it produces a falsely reassuring result.

---

## 9. Phase 5 — Driver (`src/driver/`)

```ts
class PIEDriver {
  constructor(profile: CalibratedProfile, opts?: { seed?: string; cdp?: boolean });

  async moveTo(page: Page, to: Point): Promise<Manifest>;
  async click(page: Page, selector: string): Promise<Manifest>;
  async dragElement(page: Page, selector: string, targetOffset: Point): Promise<Manifest>;
}
```

`dragElement`:

1. Resolve the selector; take `boundingBox()`.
2. Compute the handle centre, offset by a small random amount within the element — grabbing the exact geometric centre every time is itself a signature.
3. Move to the handle (a `moveTo` gesture), `mouse.down()`, dwell for a drawn pause, generate the drag manifest to `centre + targetOffset`, execute, dwell, `mouse.up()`.
4. Execute with `steps: 1` per sample and per-sample delays honouring the manifest (§8.2).
5. Return the `Manifest` — the caller needs it to correlate a trial with what was sent, and its `seed` reproduces the exact gesture.

The driver **returns** the manifest rather than swallowing it, so the lab can diff intended against delivered.

### 9.1 Definition of Done — Phase 5

- [ ] `dragElement` moves a local slider from 0 to 100 and the returned manifest round-trips through the delivery check within Phase 4 tolerances.
- [ ] 50 consecutive `dragElement` calls produce 50 distinct manifests, all satisfying the Phase 3 round-trip bound.
- [ ] Replaying a recorded `seed` reproduces the identical manifest.

---

## 10. Failure Modes (executable guardrails)

Each maps to an assertion above; none is a matter of judgement.

| Failure | Detection | Test |
| --- | --- | --- |
| Straight lines | `path_efficiency ≥ 0.999` | §6.7 |
| Constant velocity | `stddev(v)/mean(v) ≤ 0.3` | §6.7 |
| Deterministic jitter | two seeds → identical output | §6.7, §7 |
| Integer-only movement | fractional parts all zero in subpixel mode | §6.7 |
| Symmetric bell velocity | `time_to_peak_frac` ≈ 0.5 | §6.7 round trip |
| Statistics drift from profile | any fit target > 0.25σ off | §6.7 round trip |
| Non-monotonic timestamps | `t` not strictly increasing | §6.4 |
| Path always bows the same way | sign of `perp` not flipped | §6.2 |
| Always grabs the exact centre | offset not randomized | §9 |
| Transport distorts the signal | delivery fidelity out of tolerance | §8.2 |
| Lab cannot detect a robot | negative control AUC ≤ 0.95 | §8.5 |

---

## 11. Build Order

Strictly sequential. Each phase's DoD must be green before the next starts.

1. **`src/kinematics/`** — analyzer + its six analytic tests. Nothing else is meaningful until the ruler is calibrated.
2. **`src/core/prng.ts`** — seeded PRNG + Gaussian, with the reproducibility test.
3. **`src/capture/`** — recorder, fitter, JSON Schema, ≥ 20 real traces.
4. **`src/core/`** A→D — generation, with anti-guardrail assertions.
5. **`src/core/calibrate.ts`** — Stage E, until the round-trip test passes at 0.25σ.
6. **`src/lab/`** — adapter, delivery verification, discriminator, negative control, report.
7. **`src/driver/`** — public API.

An agent implementing this should treat §4.3, §6.7 and §8.5 as the acceptance criteria. If those pass, the engine works; if they do not, no amount of the output "looking human" on a plot means anything.
