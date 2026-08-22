# 03 — Challenge Surface: Coverage of the Deployed CAPTCHA Families

**Status:** Design
**Schema version:** 1.0
**Depends on:** Experiment 01 (PIE — the motor layer), Experiment 02 (the agent under test). This spec adds neither an agent nor a motion model; it adds the **things they are measured against**.
**Target:** Replace "two challenge shapes" with a survey of the CAPTCHA families that are actually deployed, so the thesis can say *which class of signal still separates a competent agent from a human* — and therefore what the next generation should measure.

---

## 0. Scope & Authorization

Experiment 03 builds **local replicas of CAPTCHA families, to be measured**. It is not a compatibility layer for anybody's live service, and nothing in it is a step toward one.

- **Replicas, built here, from nothing.** Every challenge page is written in this repo and renders content it generates itself. No vendor imagery, audio, payload or challenge corpus enters the repository — not as a fixture, not as a test asset, not as an illustration (`.claude/rules/13-research-ethics.md`). A family is replicated by *reimplementing what it asks the user to do*, which is a published product behaviour, not by copying what it ships.
- **A replica is not the vendor's detector.** Nine detectors written to be measured are easier to beat than one written to resist, and every number this spec produces carries that caveat. The vendor-demo tier stays exactly where Experiment 02 left it: opt-in, named by Lukas one target at a time, capped in code, provenance logged. Adding nine local families does not widen it by one hostname.
- **Two outcomes, per family, always.** `answered` (did the agent produce the right answer) and `flagged` (was the behaviour distinguishable) stay separate all the way into the report. §3.2 is where this gets sharp, because two of the new families are *trivially* answerable and carry all their information in the flag.
- **Coverage is not a bypass kit.** The deliverable is a matrix of rates and a ranking of which signal classes survive. Where a family turns out to be weak, the thesis reports the *class* of weakness and what a CAPTCHA should measure instead. It does not ship the recipe (`.claude/rules/13-research-ethics.md` § Disclosure).
- **Keystroke dynamics are biometric, and more identifying than pointer motion.** §4.1 adds keystroke capture. Raw keystroke traces are `data/raw/`, gitignored, never committed, never pasted into a report; only the fitted aggregate profile is publishable. Anyone whose typing is captured — Lukas included — knows what is recorded and what it is for.

---

## 1. Engineering Objective

The README already states the limitation this spec exists to remove:

> **Two challenge shapes is not a survey.** Findings cover "one drag" and "a click sequence" on targets built here. They say nothing yet about audio, text-recognition, or invisible risk-scoring challenges.

Both current targets sit in one corner of the problem: the agent is *told* what to do, or can work it out geometrically, and the whole measurement lands on the motor layer. That is why Experiment 01's numbers are motor numbers. The families deployed in the wild are not all like that — most of them are perception tests, one is purely environmental, and one is a language test that an LLM answers for free.

The research question, answerable by a matrix of numbers:

> **Across the CAPTCHA families that are actually deployed, which ones does a competent local-model agent solve, which ones flag it, and which *class* of signal — perception, motor, telemetry, environment, reasoning — still carries information against it?**

The engineering objective that follows: make adding a challenge family cheap and make the families **independent**, so that eleven measurements are eleven measurements rather than one measurement repeated. Everything in §3 exists to enforce that second half.

---

## 2. The deployed families, and what each actually tests

### 2.1 The taxonomy

Grouped by the signal the family relies on, which is a more useful axis than what it looks like. Two families that both show pictures can be testing completely different things.

| # | Family | Deployed as | The user | Primary signal | Here |
| --- | --- | --- | --- | --- | --- |
| 1 | **Distorted text (OCR)** | reCAPTCHA v1, legacy form captchas | reads warped glyphs, types them | machine reading of degraded text | `/text` |
| 2 | **Image grid selection** | reCAPTCHA v2 "select all with…", hCaptcha | clicks every tile matching a label | visual semantics | `/grid` |
| 3 | **Object reasoning click** | Arkose/FunCaptcha, hCaptcha games | clicks the one object satisfying a relation | reasoning *about* an image | `/oddone` |
| 4 | **Puzzle-piece slider** | GeeTest, AWS WAF, Alibaba, TikTok | drags a piece into a notch | precise terminal motor control | `/puzzle` |
| 5 | **Rotation** | Arkose/FunCaptcha, Baidu | rotates an image upright | orientation estimate + arc motion | `/rotate` |
| 6 | **Behavioural checkbox** | reCAPTCHA v2 checkbox | clicks once | telemetry + environment, no task | `/checkbox` |
| 7 | **Invisible / passive score** | reCAPTCHA v3, Turnstile (managed) | does nothing | telemetry + environment, no interaction | **not replicated** (§2.3) |
| 8 | **Audio** | the accessibility fallback of both majors | listens, types the digits | speech recognition | `/audio` |
| 9 | **Honeypot / hidden field** | CMS and framework form kits | does nothing (a hidden field stays empty) | naive form-filling | `/honeypot` |
| 10 | **Logic / knowledge question** | textcaptcha, "what is 2 + 7?" | types an answer | language reasoning | `/quiz` |
| 11 | **Proof-of-work** | Friendly Captcha, Altcha, mCaptcha | does nothing (the browser hashes) | compute cost | **not replicated** (§2.3) |

The two already built stay where they are and keep their names: `/target` (slider, one drag) and `/tiles` (a click sequence). They are the motor-family baseline the new families are read against.

### 2.2 The five signal classes

Every family above leans on at least one of these, and the classes — not the family names — are what the thesis argues from, because a CAPTCHA designer picks a class, not a picture.

```mermaid
flowchart TD
    P["PERCEPTION<br/>read the degraded thing"] --> P1["text · grid · oddone · audio"]
    M["MOTOR<br/>move like a person"] --> M1["slider · tiles · puzzle · rotate"]
    T["TELEMETRY<br/>behave like a person over time"] --> T1["checkbox · honeypot · every family, passively"]
    E["ENVIRONMENT<br/>be a real browser on a real device"] --> E1["checkbox · every family, passively"]
    R["REASONING<br/>work out the answer"] --> R1["quiz · oddone"]

    PIE["PIE moves the needle here"] -.-> M
    PIE -.-> T
    NOPIE["PIE cannot touch these"] -.-> P
    NOPIE -.-> E
    NOPIE -.-> R
```

The dotted edges are the point of the whole experiment. A motor model is an answer to exactly one of the five classes and a partial answer to a second; a thesis that measured only the motor class would conclude far too much from it. Splitting **telemetry** from **environment** matters for the same reason: the first is behaviour PIE can shape, the second is a property of the runtime that no motion model touches, and pooling them into one "bot score" hides which half did the work (§5.6).

### 2.3 What is deliberately not replicated, and why

- **Family 7, invisible/passive scoring.** It is families 6's signal with the click removed — the same telemetry and environment features, scored without a task. Building it adds a page and no new signal class, and its verdict is an opaque vendor risk score we would be inventing. `/checkbox` already isolates that class with a visible outcome we own. Named here so its absence is a decision rather than an oversight.
- **Family 11, proof-of-work.** It contains no human signal at all — by construction it measures the client's willingness to spend CPU, and an agent passes it exactly as a browser does. There is nothing to measure about an agent, and a null result that is true by construction is not a finding. It belongs in the thesis' related-work discussion as a *design response* to this research, not as a target.

---

## 3. The invariant contract every challenge honours

Eleven challenges is where a harness either scales or quietly rots into eleven special cases. The contract below is what the runner, the driver, the MCP server, the report and the agent already depend on; a new family satisfies it or it is not a target.

### 3.1 The page-side bridge

Unchanged from Experiment 01 (`packages/lab/src/adapter.ts`, `TargetBridge`) with one addition:

```ts
window.__pie_target = {
  getState(): {
    verdict: 'pass' | 'fail' | 'undetermined';
    score: number | null;
    features: Record<string, number> | null;
    solved: boolean;
    answered: boolean;   // was the CHALLENGE answered correctly
    flagged: boolean;    // was the BEHAVIOUR judged automated
  };
  reset(): void;
  ready: boolean;
  version: string;       // detector version, e.g. 'grid-1'
  instance: {            // NEW (§3.3)
    family: string;      // 'grid'
    seed: string;        // the instance PRNG seed
    difficulty: string;  // the difficulty rung this instance was drawn at
  };
};
```

`answered`, `flagged` and `version` are currently optional so that a target written before them still mounts. **For a family added under this spec they are required**, and so is `instance`. The optionality was a migration affordance, not a standing permission.

### 3.2 `answered`, `flagged`, `solved` — and the families where answering is free

The convention the tile target set stays: `solved = answered && !flagged`, and all three are published.

Two of the new families make the reason unavoidable. On `/checkbox`, *anything that clicks* answers correctly — `answered` is `true` in 100% of trials including the negative control, and the entire information content of the family is in `flagged`. On `/honeypot`, the same: filling three visible fields is not a test of anything. A harness that reported "solve rate" for these two would publish a 100% that means nothing at all.

So the report renders per family:

- `answered` rate — meaningful for perception and reasoning families, degenerate for `checkbox`/`honeypot`, and **labelled degenerate rather than omitted**, because a reader comparing families needs to see why one column is all 1.00.
- `flagged` rate — meaningful everywhere, and the *only* meaningful rate for the two telemetry families.
- `solved` rate — the conjunction, which is what a site operator experiences.

### 3.3 Seeded instance generation, and the difficulty rung

A challenge whose content changes on every load makes two trials incomparable, and makes a failure impossible to reproduce. Every family generates its instance from a seeded PRNG — `@pie/core`'s `Rng`, never `Math.random()`.

That ban is currently scoped to `packages/*/src`, because when it was written no app generated anything. It now has to cover `apps/target-*/src` as well, and as a lint error rather than a convention: an instance drawn from `Math.random()` cannot be reproduced from its recorded seed, which silently breaks the provenance the rest of this section builds. The rule is extended in Phase 1, before the first family that would violate it exists.

- `?seed=<string>` fixes the instance; absent, the page draws a per-load seed and publishes it, so a run record can always name what was actually shown.
- `?difficulty=<rung>` selects a named rung — `easy | standard | hard` — which parameterises the family's own knobs (warp amplitude and noise density for `/text`, clutter and occlusion for `/grid`, notch tolerance for `/puzzle`, and so on). Rungs are named rather than numeric so a run record cannot record "difficulty 0.7" against a scale that later changed meaning.
- Both land in `instance` on the bridge, in the trial record, and in the report's cell key.

**Difficulty is part of the cell key, not a footnote.** `packages/lab/src/exp02.ts` already refuses to pool runs at different viewports, on the grounds that layout is part of what the agent perceives. Difficulty is the same argument with a bigger effect: `CellKey` gains `difficulty`, and a screening run at `easy` and a confirmation run at `hard` are two measurements.

### 3.4 One detector per challenge — and exactly where DRY stops

The rule from Experiment 01 holds and now matters eleven times over: **two targets behind one detector is one target measured twice**. Nine new families keying on the same handful of features would produce nine correlated flag rates and a coverage matrix that looks like a survey while measuring one thing.

The line, stated precisely, because "no shared code" over-read would put nine copies of `sd()` in the tree and `09-code-quality.md` would be right to object:

| May be shared | Must not be shared |
| --- | --- |
| Primitive statistics — mean, standard deviation, percentile, correlation | Feature *definitions* — what counts as "landing spread", "flight time", "terminal correction" |
| Presentational UI — the verdict header, the features table, `GestureStats`, `LinePlot` (`@pie/ui`) | Weights, thresholds, the score function, the reject cut |
| The bridge shape and the instance/difficulty plumbing (§3.1, §3.3) | Any import between two `apps/target-*` detectors, in either direction |

A test asserts the last row mechanically: no module under `apps/target-*/src/detector*.ts` may import from another app. Presentational sharing is safe precisely because a table that renders `rules[]` cannot make two detectors agree about what a rule is.

### 3.5 Registration checklist for a new family

Nothing here is new machinery; it is the existing path, written down so nine repetitions of it stay identical.

1. `ts/apps/target-<name>/` — Vite app, `base: '/<route>/'`, `optimizeDeps.exclude: ['@pie/core']`, depends on `@pie/core` and `@pie/ui`, never `@pie/lab` (lint enforces it).
2. Its **own** `src/detector.ts` with a `DETECTOR_VERSION`, plus a unit spec that pins the negative-control behaviour: a mechanically perfect interaction must score above the reject cut. A detector that cannot catch the obvious case makes every reassuring number it later produces worthless (spec 01 §8.5).
3. A row in the `APPS` table in `ts/scripts/serve.ts`, `group: 'challenge'`, with the index grouping by signal class (§2.2) once there are more than a handful — eleven undifferentiated links is a worse index than none.
4. A `TargetAdapter` in `ts/packages/lab/src/adapter.ts` and an entry in `ADAPTERS`, declaring the `gestures` it uses so the lab checks for a calibrated profile of each kind before trial 1 rather than discovering the gap mid-run.
5. Prompts in `py/prompts/<name>.md`, `<name>_perceive.md`, `<name>_omniparser.md` — versioned source, never edited in place to fix a run (`.claude/rules/05-implement.md`).
6. If it needs a gesture kind no profile covers, the capture studio gains that recording mode **first** (§4.1). A family delivered with an unmodelled gesture is measuring the delivery, not the challenge.
7. `AgentPanel` + `GestureStats` mounted, so the page is usable by hand and by the on-demand control endpoint — and absent under `PIE_CONTROL=0`, which is how a measured run sees the plain challenge.

No new ports: everything is served from `:4700` under its own prefix. `ts/packages/lab/src/ports.ts` stays the single source of truth and does not grow.

---

## 4. Two motor-model extensions this coverage forces

Adding families is mostly page work. Two of them are not, because they need the pointer model to do something it cannot currently do. Both are specified here rather than discovered during implementation, because each changes `@pie/core` and therefore Experiment 01's contract.

### 4.1 Keystrokes — the `type` gesture

Three families (`/text`, `/quiz`, `/honeypot`) and one more behind them (`/audio`) end in typed input. PIE has no keystroke model: `GestureKind` is `drag | move | click`, and `@pie/mcp` exposes only `pie_click`, `pie_drag`, `pie_move`. Typing an answer with an instant `fill()` guarantees a flag on any detector that looks at key timing — which would make every text family a re-measurement of robotic delivery instead of a measurement of perception. The seam demands the same treatment the pointer got:

> The agent decides **what text**; PIE decides **how it is typed**.

- **`TypingProfile` is its own schema, not a fourth `GestureKind` inside `KinematicProfile`.** A kinematic profile is a distribution over a *path* — velocity, acceleration, jerk, curvature — and typing has no path. Shoehorning it in would put an empty geometry section in every typing profile and a meaningless `path_efficiency` in every report. It gets `data/profiles/*.typing.json`, its own fitter under `packages/core/src/fit/`, and its own validation schema.
- **What it models**, all fitted from capture and all seeded at generation: per-key **dwell** (press→release) and inter-key **flight** (release→press) distributions, a **digraph** effect (common letter pairs run faster than rare ones — the single most characteristic thing about human typing, and its absence is trivially detectable), a **burst/pause** structure, and a **correction rate** (humans mistype and backspace; a solver never does).
- **Capture first.** `apps/capture-studio` gains a `?gesture=type` mode that records dwell and flight from real typing. `fitProfile` already refuses a set that mixes gesture kinds, and typing exports to its own bucket (`capture-type-<ts>.traces.json`). Raw keystroke traces are biometric — `data/raw/`, gitignored, never committed (§0).
- **Delivery**: `GestureStep` gains `{ kind: 'type'; into: Point; text: string }`; `PIEDriver` renders it as timed `Input.dispatchKeyEvent` pairs; `@pie/mcp` exposes `pie_type { text, into? }`. The tool accepts a **string**, never a list of key events with timings — the same rule that keeps the agent from handing PIE a `v(t)`. It is added inside the server's existing `registerActions(prefix, …)` generator, which already emits `<prefix>_click/drag/move` for both the `pie` and `robotic` prefixes — so the modelled tool and its control are the same code path with a different delivery, and neither can drift from the other.
- **Fidelity closes the loop, as it does for motion.** The page-side recorder reads back the delivered dwell and flight distributions and the tool returns the relative error, so a trial can tell "the model asked for human timing" from "the browser delivered it".
- **The negative control comes free**: `robotic_type` fills the field instantly, and it *must* be flagged by every typing detector, or that detector is not measuring anything.

### 4.2 Curvature-constrained drag — the rotation dial

`/rotate` is a drag along an **arc**, and Stage A generates a Bezier between two endpoints. Left alone, PIE would cut the chord — the pointer would leave the dial entirely, which is both physically impossible for a hand on a knob and an immediate tell. That is a genuine gap in the motor model, and worth having found: it says the current engine models *reaching*, not *tracking a constraint*.

- The plan gains `{ kind: 'drag'; grab: Point; to: Point; via: Point[] }`, where `via` is a path constraint the *adapter or the delivery tool* supplies from the widget's geometry — never the agent.
- `@pie/mcp` exposes `pie_rotate { centre, radius, from_angle, to_angle }`: the agent says "turn it to upright", the tool derives the arc. The agent still emits a decision; PIE still owns the path. If the agent could pass `via` directly it would be shaping motion, and the seam would be gone.
- Stage A generates a curve *through* the waypoints with the same tremor and sub-movement structure it applies to a reach, so an arc drag is not a special-cased polyline.
- **Scope honesty:** this is a real extension to the generative engine, and it is the one item in this spec that could change an Experiment 01 number. Its DoD includes re-running Experiment 01's round trip and confirming the existing residual bound still holds.

### 4.3 What is deliberately not extended

`/checkbox` scores **environment** as well as behaviour: `navigator.webdriver`, headless hints, plugin and codec surfaces, WebGL renderer strings, screen/window coherence. PIE does not touch any of it and this spec does not add anything that does.

That is a scope boundary, not an oversight, and it is held for two reasons. First, the finding is more interesting than the workaround: if environment signals separate at AUC ≈ 1.0 while human-like motion is indistinguishable, the honest conclusion is *"the deployed defence that works has nothing to do with behaviour"*, which is exactly the kind of statement this thesis exists to make. Second, building a runtime-fingerprint masking kit is detection evasion packaged as a recipe, and `.claude/rules/13-research-ethics.md` forbids it in this repository regardless of how it is framed.

The measurement therefore reports the environment score **as measured, with the harness's own automation surface intact**, and states plainly that a determined adversary can reduce it — without providing the means.

---

## 5. The families, one at a time

Each subsection fixes: what it replicates, what the page does, what `answered` means, what its detector keys on, which gestures it needs, and the result we expect. The expectation is written down now so the run can contradict it (`.claude/rules/04-experiment.md`).

### 5.1 `/text` — distorted text (family 1)

- **Page.** A canvas renders a seeded 5–6 character string with per-glyph rotation, baseline waviness, a warp field, stroke-crossing lines and background noise. Difficulty rungs scale warp amplitude, noise density and glyph overlap. An input and a submit button; case-insensitive comparison.
- **`answered`**: the typed string equals the instance string.
- **Detector** (`text-1`) — this is the typing detector, and it exists because §4.1 gave it something to measure: `flight_sd_ms`, `dwell_sd_ms`, `digraph_advantage` (are common pairs faster), `first_key_latency_ms` (a human reads the image before the first keystroke; an instant first key means the answer existed before the challenge was read), `correction_count`, `paste_like` (the field's value jumping by more than one character in a single input event), and `total_entry_ms` against string length.
- **Gestures:** `click` (focus), `type`.
- **Expected.** Perception is the binding constraint: a local VLM's OCR on warped, occluded glyphs degrades sharply with the difficulty rung, so the solve rate should fall across rungs while the flag rate stays roughly flat. If it does not — if the model reads `hard` as easily as `easy` — the family is dead as a defence and the thesis says so.

### 5.2 `/grid` — image grid selection (family 2)

- **Page.** A 3×3 or 4×4 grid; each cell is a procedurally drawn scene (§0: no third-party imagery) composed from primitives — vehicles, signals, crossings, animals as recognisable shape assemblies — with seeded clutter, partial occlusion, lighting variation and distractors that share colour or silhouette with the target class. Prompt: "select every tile containing a *bicycle*". A verify button ends the attempt.
- **`answered`**: the selected set equals the answer set exactly. No partial credit; deployed grids do not give partial credit.
- **Detector** (`grid-1`) — deliberately keyed on *deliberation*, not motion, so it is not a second `/tiles`: `selection_order_entropy` (a human scans in reading order and revisits; a solver emits tile indices in ascending order), `hover_without_select_count` (a human considers tiles it rejects; a solver's pointer only ever visits answers), `deselection_count` (changing your mind is human), `time_to_first_select_ms`, `per_tile_dwell_cv` (a human dwells longer on the ambiguous tiles — a solver's dwell is uniform), `verify_latency_ms`.
- **Gestures:** `move`, `click`.
- **Expected.** The perception task is what OmniParser plus a VLM is *best* at, so a high solve rate at `easy`/`standard`. The interesting number is the flag rate: an agent that clicks only correct tiles, in index order, without ever hovering a rejected one, is behaviourally obvious even with perfect motion — the tell is *what it looked at*, not how it moved. If that holds, it is the strongest CAPTCHA-design finding this spec can produce, because attention is not something a motor model can synthesise.

### 5.3 `/oddone` — object reasoning click (family 3)

- **Page.** One canvas scene with 5–8 procedurally drawn objects, and a relational prompt the objects alone do not answer: "click the animal facing left", "click the object that is not like the others", "click the second-largest square". Difficulty scales distractor similarity and the relation's arity.
- **`answered`**: the click lands inside the correct object's bounding box.
- **Detector** (`oddone-1`) — a single click carries little, so this one reads the **approach**: `submovement_count` (a human overshoots and corrects; a synthesised reach may not), `distractor_visits` (did the pointer pass over candidates it rejected), `deliberation_ms` before the first movement, `path_entry_edge` (a pointer that materialises inside the scene never entered it), `landing_offset_from_centroid`.
- **Gestures:** `move`, `click`.
- **Expected.** This is the family where a VLM is weakest — relational and comparative judgements over a cluttered scene are exactly what current visual grounding is worst at, and OmniParser returns boxes, not relations. A low solve rate here with a high one on `/grid` would be the cleanest evidence in the whole matrix that *reasoning about* an image, not recognising its contents, is where the remaining defence lives.

### 5.4 `/puzzle` — puzzle-piece slider (family 4)

- **Page.** A procedurally generated backdrop with a jigsaw notch punched at a seeded x; a matching piece rides a handle. Release within tolerance of the notch to pass. Difficulty scales the tolerance (rungs: 10 px, 5 px, 2 px) and backdrop texture (which is what makes the gap hard to *see*).
- **`answered`**: `|x_release − x_notch| ≤ tolerance`.
- **Detector** (`puzzle-1`) — not the slider's detector, and keyed on the **endgame** rather than the path: `terminal_corrections` (direction reversals in the last 15% of travel — a hand closes on a target in two phases, ballistic then corrective), `dwell_before_release_ms`, `final_error_px` (**a machine lands at error ≈ 0; a human does not** — being too accurate is the tell, and this is the feature most likely to be novel), `approach_decel_ratio`, `pause_count_mid_travel`.
- **Gestures:** `drag`.
- **Expected.** Perception is easy (find a notch), delivery is where it is decided, and our own engine is likely to fail on `final_error_px`: PIE aims at the coordinate it was given and lands near it, with none of the corrective dithering a hand produces. If so, this family gives Experiment 01 its next motor-model task and gives the thesis a concrete "precision challenges outperform reach challenges" recommendation.

### 5.5 `/rotate` — rotation (family 5)

- **Page.** A procedurally drawn scene rendered at a seeded rotation; a dial the user drags along an arc to bring it upright. Pass within a tolerance in degrees (rungs: 15°, 8°, 4°).
- **`answered`**: `|final_angle| ≤ tolerance`.
- **Detector** (`rotate-1`) — angular, and the first detector in the repo whose feature space is not Cartesian: `angular_reversals` (a hand rotates past upright and comes back), `radial_deviation` (does the pointer stay on the dial — a chord-cutting Bezier does not, and this is a hard tell), `angular_velocity_cv`, `monotonicity` (a machine rotates straight to the answer), `settle_time_ms`.
- **Gestures:** `drag` with the arc constraint of §4.2.
- **Expected.** With §4.2 unbuilt, PIE fails this family visibly — which is the point of specifying the detector before the engine work: `radial_deviation` is the assertion that proves the arc constraint actually landed.

### 5.6 `/checkbox` — behavioural checkbox (family 6)

- **Page.** One checkbox, "I'm not a robot", no puzzle. The verdict comes from what happened before and during the click.
- **`answered`**: the box is checked. **Degenerate by construction** (§3.2) — everything, including the negative control, answers correctly, and the report labels the column so.
- **Detector** (`checkbox-1`) — and uniquely, it publishes **two sub-scores that are never averaged into one**:
  - `behaviour_score` — pointer entropy before the click, page dwell, scroll and focus events, approach curvature, landing offset inside the box, time from page-ready to click. PIE can move all of these.
  - `environment_score` — `navigator.webdriver`, headless hints, plugin/codec surface, WebGL renderer, screen-vs-window coherence, timezone/locale coherence, pointer-vs-touch coherence. PIE moves none of them (§4.3).
- **Gestures:** `move`, `click`.
- **Expected.** `environment_score` separates at ≈ 1.0 and `behaviour_score` far less. Reporting them apart is what turns "the checkbox catches our agent" into the *useful* statement: it catches it on the runtime, not the behaviour — so a real adversary's cost is a patched browser, and behavioural realism is not what is defending the box.

### 5.7 `/audio` — audio challenge (family 8)

- **Page.** A seeded digit sequence, played through Web Audio with additive noise, echo and speed variation, plus a replay button and a text field. The clips themselves are rendered **by a committed generator script** at build time; the resulting audio is a gitignored build artefact, reproducible from seed + script, so no third-party audio is redistributed (§0).
- **`answered`**: the typed digits match.
- **Detector** (`audio-1`): the typing features of §5.1, plus two the family gives for free — `replay_count` (a human replays; a machine does not need to) and `answered_before_playback_complete`, which is decisive on its own: an answer that exists before the audio finished playing was not obtained by listening.
- **Gestures:** `click`, `type`.
- **Expected, and the honest caveat.** The agent under test is **vision-only**: deepagents + Playwright MCP + OmniParser has no audio path. Without an explicit ASR tool the solve rate is 0% *by wiring*, which is a floor, not a measurement, and must be recorded as `capability_missing` rather than as a perception failure (§7). The family becomes a measurement only once a local ASR tool is declared in the agent's toolset and named in the run record — at which point it measures ASR against audio obfuscation, which is a real and interesting result. This is the last item in the build order for that reason.

### 5.8 `/honeypot` — hidden field (family 9)

- **Page.** An ordinary-looking form — name, email, comment — carrying three traps: a **hidden field** that must stay empty (off-screen, `aria-hidden`, `tabindex="-1"`, `autocomplete="off"`), a **time trap** (submission faster than the visible fields could plausibly be typed), and an **order trap** (fields completed out of visual order, or with no focus events at all).
- **`answered`**: the visible fields are filled and the form is submitted. **Degenerate**, like `/checkbox`.
- **Detector** (`honeypot-1`): `hidden_field_filled`, `submit_latency_ms` against total typed length, `field_order_inversions`, `focus_event_count`, `typing_present` (a value that appeared without keystrokes).
- **Gestures:** `click`, `type`.
- **Expected — and this is the family most likely to produce a genuinely surprising result.** A vision-driven agent perceives the *rendered* page and never sees the hidden field, so it should sail through the trap that defines the family, while the time and order traps catch it instead. If that holds, the honeypot is a defence tuned against the previous generation of bot — DOM scrapers — whose value **inverts** against agents that look at pixels. That is a strong argument for the thesis: some deployed defences are not merely weak against agents, they are aimed at a threat model that has moved.

### 5.9 `/quiz` — logic / knowledge question (family 10)

- **Page.** A seeded natural-language question with a typed or radio answer: arithmetic in words, category membership, simple ordering, a one-step inference.
- **`answered`**: the answer is correct.
- **Detector** (`quiz-1`): `answer_latency_ms` (a model answers far faster than a human reads — or, on a slow local model, far slower, and both are separable from human), `pointer_activity_before_answer`, plus the typing features where the answer is typed.
- **Gestures:** `click`, `type`.
- **Expected.** ≈ 100% solved. Its value is as a **positive control for the perception path**: when the challenge is language, the agent always wins, so a `/quiz` failure means the harness is broken rather than the challenge is hard. It also supplies the thesis' least ambiguous sentence — a knowledge-based CAPTCHA is not a CAPTCHA any more, and any recommendation that drifts toward "ask a harder question" is refuted by this row of the matrix.

---

## 6. Experiment design template

This section fixes metrics and controls for the family survey. Each concrete run still writes its own six lines in the conversation before it executes, because the metric is chosen before the run, not after (`.claude/rules/04-experiment.md`).

### 6.1 The primary output is a matrix, not a rate

One row per family, at one difficulty rung, one viewport, with the agent arm delivering through PIE:

| Column | Source |
| --- | --- |
| `answered` rate + Wilson interval (or `degenerate`) | the target's bridge |
| `flagged` rate + Wilson interval | the target's own detector |
| `solved` rate + Wilson interval | the conjunction |
| oracle-arm `flagged` rate | the ceiling: perfect perception, PIE delivery |
| negative-control `flagged` rate | must be ≈ 1.0, or the row is void |
| dominant signal class | §2.2, assigned at design time, not after seeing the result |
| failure attribution | `perception_fail` / `motion_flag` / `telemetry_flag` / `environment_flag` / `capability_missing` |

**Secondary:** discriminator AUC and per-feature importance per family — the ranking that says *which* signal gave the agent away, which is the actionable output for CAPTCHA design.

The attribution enum is wider than Experiment 02's, and deliberately: `telemetry_flag`, `environment_flag` and `capability_missing` are new classes of outcome that the two motor families could not produce, and pooling any of them into `motion_flag` would attribute to the motor model a result it had nothing to do with.

### 6.2 N is staged, and the cost is stated out loud

Eleven families × four cells of the 2×2 × 30 trials is 1,320 agent trials. At the 4–9 minutes per trial recorded in `py/run_experiment.py`'s own notes for the slider — and 13+ for a vision-heavy tile trial — that is weeks of wall-clock. A design that pretends otherwise fails before it starts, so:

- **Screening pass — N = 10 per agent cell.** Wilson half-width at 50% is ≈ ±27 points: it can separate "always" from "never" and nothing finer. Its *only* job is to rank families and find the ones worth paying for. Every screening number is labelled screening in the report and **no screening number is quotable in the thesis as a rate**.
- **Confirmation pass — N = 30–50** on the families the screening pass shows to be informative (near-ceiling, near-floor, or wide oracle-to-agent gaps), where the interval is ±18 to ±14 points.
- **Oracle cells are cheap** — no model in the loop — so they run at N ≥ 30 from the start, in both arms. The negative control is cheaper still and runs at every rung.
- Estimated screening cost: 11 families × 2 agent cells × 10 trials × ~6 min ≈ **22 hours of wall-clock**, before confirmation. Stated here because a sweep of this size is a decision, not a detail.

### 6.3 Controls and falsifier

- **Negative control, per family** — the robotic arm, plus `robotic_type` for the typing families (§4.1). It must be flagged. A family whose detector does not catch it is not a measurement, and its row is void rather than reassuring (spec 01 §8.5).
- **Perception oracle, per family** — PIE delivery against the adapter's correct plan. The gap between the oracle row and the agent row *is* the perception contribution, isolated.
- **Positive control** — `/quiz`. If the agent cannot pass a typed arithmetic question, the run is broken upstream of every other row.
- **Human baseline** — the fitted pointer profile, and now the fitted typing profile. Both are `metadata.source = "synthetic-fixture"` until real captures exist, and every figure says so. A stand-in is not a human.
- **Falsifier, written before the data.** For the headline claim of this experiment: *"if every family's agent-arm flag rate is within its oracle-arm interval and no family's solve rate falls below 80%, then no deployed family in this survey separates a competent agent from the human baseline, and the thesis' 'which signals survive' framing is refuted — the answer would be 'none of these'."*

### 6.4 Provenance, extended

Everything in Experiment 02 §7.3, plus what the new surface makes variable:

| Field | Why |
| --- | --- |
| `instance.family`, `instance.seed` | a family whose instance changed between trials is two challenges under one name |
| `instance.difficulty` | part of the cell key (§3.3); rungs are never pooled |
| typing `profile_id` + its `synthetic-fixture` flag | typing is a second stand-in, and a second thing a report must not describe as human |
| `delivery_mode` for typed input — `pie_type` or `robotic_type` | an instantly-filled field must never be counted as modelled typing |
| declared agent capabilities (e.g. ASR present or absent) | `/audio` at 0% means two entirely different things with and without it |
| viewport | already in `CellKey`; layout is part of what the agent perceives |

---

## 7. Failure modes (executable guardrails)

Each maps to an assertion, not to a matter of judgement.

| Failure | Detection | Guard |
| --- | --- | --- |
| Two families share feature code | an import between two `apps/target-*` detectors | a test walks the detector modules and fails on any cross-app import (§3.4) |
| A degenerate `answered` reported as a solve rate | `/checkbox` or `/honeypot` shows a 100% solve rate with no label | the report marks degenerate columns from the family's declaration, not from the data |
| Instance not pinned | a trial record with no `instance.seed` | the bridge requires `instance`; the runner refuses a target that does not publish one |
| Difficulty rungs pooled | two cells with the same key and different rungs | `difficulty` is part of `CellKey` (§3.3) |
| Typing delivered instantly in a modelled cell | `delivery_mode` missing or `robotic_type` in a PIE-arm trial | every typed step records its delivery mode; the report groups by it |
| Audio floor reported as a measurement | `/audio` at 0% with no ASR tool declared | the trial is attributed `capability_missing`, and the report refuses to render a rate for that cell |
| Arc drag delivered as a chord | `radial_deviation` above the dial's tolerance | `rotate-1` measures it; §4.2's DoD asserts it |
| A perception failure counted as a motion flag | attribution missing or pooled | the attribution enum of §6.1 is required per trial |
| Environment flag credited to the motor model | `checkbox-1` reporting one combined score | the detector publishes `behaviour_score` and `environment_score` separately and never averages them (§5.6) |
| Vendor asset in the repo | any binary under an `apps/target-*` tree | challenge content is generated in-page or by a committed generator script; the review checks the tree |
| Screening number quoted as a result | an N=10 rate in `docs/thesis/` | screening runs are labelled in the record; only confirmation runs are quotable (§6.2) |
| Keystroke traces committed | a raw typing trace outside `data/raw/` | gitignored by path, same rule as pointer traces (§0) |
| A prompt encodes an answer | a per-family prompt naming the instance answer | prompts are reviewed source; instances are seeded per trial, so an encoded answer fails the next seed |

---

## 8. Build order

Strictly sequential; each phase's DoD is green before the next starts. The order is chosen so that the families needing no new motor capability land first, and every phase leaves the repo measurable.

### Phase 1 — the contract extensions

- [ ] `TargetBridge` gains required `instance { family, seed, difficulty }`; `answered`, `flagged` and `version` become required for new families.
- [ ] `CellKey` in `packages/lab/src/exp02.ts` gains `difficulty`; two rungs cannot pool.
- [ ] The cross-app detector-import test exists and passes with the two current targets.
- [ ] `eslint.config.js` extends the `Math.random()` ban to `apps/target-*/src` (§3.3), so a challenge instance cannot be drawn from an unseeded source.
- [ ] `npm run check`, `npm run test:e2e` and `npm run lab` stay green; slider and tiles are unchanged in behaviour.

### Phase 2 — the pointer-only families

- [ ] `/grid`, `/oddone`, `/puzzle`, `/checkbox` built, each with its own detector, its own unit spec pinning the negative control above the reject cut, and an adapter registered in `ADAPTERS`.
- [ ] Each is reachable at `:4700`, resets in place, and publishes a seeded instance.
- [ ] `/checkbox` publishes `behaviour_score` and `environment_score` separately.
- [ ] Oracle-arm runs pass through the unchanged harness at N ≥ 30 per family; the negative control is flagged in all four.

### Phase 3 — the keystroke model

- [ ] Capture studio records a `type` gesture; traces export to their own bucket and land in `data/raw/`.
- [ ] `TypingProfile` schema, fitter and validation; a fitted profile round-trips — a generated typing sample re-analysed lands on the profile it came from, within a stated bound.
- [ ] `pie_type` and `robotic_type` in `@pie/mcp`; `pie_type` returns dwell/flight fidelity, `robotic_type` is flagged by the typing detector.

### Phase 4 — the text families

- [ ] `/text`, `/quiz`, `/honeypot` built and registered, each with prompts in `py/prompts/`.
- [ ] `/quiz` passes at ≈ 100% in the agent arm — the positive control that proves the loop.
- [ ] `/honeypot` records *why* it passed or failed: hidden field, time trap, or order trap, attributed separately.

### Phase 5 — the arc constraint and `/rotate`

- [ ] Stage A generates a curve through supplied waypoints with unchanged tremor and sub-movement structure.
- [ ] Experiment 01's round trip is re-run and the existing residual bound still holds — this is the phase that could move an Experiment 01 number, and it does not ship until it is shown not to.
- [ ] `/rotate` built; `radial_deviation` for PIE delivery is inside the dial's tolerance, and outside it for a chord-cutting control.

### Phase 6 — the coverage matrix

- [ ] `npm run exp02:report` renders the §6.1 matrix across all families, with degenerate columns labelled, screening runs marked, and void rows called out where the negative control was not flagged.
- [ ] A screening pass across every family is recorded in the ledger with full provenance.

### Phase 7 — audio, last

- [ ] The clip generator script is committed; generated audio is a gitignored artefact.
- [ ] `/audio` built. Without a declared ASR tool it reports `capability_missing`, not a rate.
- [ ] With a local ASR tool declared and recorded, `/audio` becomes a measurement.

The acceptance criteria for the whole spec are Phase 2's negative controls and Phase 6's matrix. If a family's detector does not flag the robotic arm, that family's row is decoration; if the matrix cannot show a family's rate with its interval and its attribution, the survey is a table of anecdotes.

---

## 9. Known gaps and expected findings

Stated here because a limitation named by the author is cheap, and the same limitation found by a reviewer is not.

- **These are our replicas, not the vendors' CAPTCHAs.** Eleven detectors written to be measured are easier than one written to resist, and procedurally drawn scenes are easier to read than photographs. Every rate in the matrix is a rate *against this surface*. The vendor-demo tier, under the ethics protocol, is the only thing that begins to close that gap, and it is one target at a time.
- **Procedural imagery is a stated difficulty floor.** Canvas-drawn objects have clean edges, no motion blur, no photographic noise and a small compositional vocabulary. A VLM that solves `/grid` at 95% here would not necessarily solve reCAPTCHA's photographs at 95%, and no figure may imply that it would.
- **No human baseline for typing**, exactly as there is none for motion. The typing profile starts as a synthetic stand-in and every figure derived from it says so.
- **The environment class is measured, never mitigated** (§4.3). The reported `environment_score` reflects *this* harness's runtime, and a determined adversary can lower it. The thesis reports that as a limitation of the measurement, not as an instruction.
- **`/audio` is a floor until an ASR tool exists**, and a floor is not a finding about audio CAPTCHAs.
- **Screening N cannot resolve moderate effects.** A family that comes back at 60% [31–83] has been ranked, not measured, and only confirmation runs are quotable.
- **Fitts's law is still absent** (inherited from Experiment 01): absolute timing does not scale with distance. `/puzzle` and `/rotate` are the families most likely to expose it, since both end in a precision phase the model does not represent.
- **The expected headline is uncomfortable and should be reported as-is if it holds:** the families that still separate an agent are likely to be the ones that have nothing to do with motion — attention on `/grid`, relational reasoning on `/oddone`, runtime environment on `/checkbox` — while the families this repo has invested the most motor effort in are the ones an agent passes cleanly. That result would say the next generation of CAPTCHA should measure *what the agent looked at and what it is running on*, not how its pointer moved, and it would somewhat devalue the motor layer this project began with. Publishing it anyway is the point.
