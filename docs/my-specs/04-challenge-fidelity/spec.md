# 04 — Challenge Fidelity: Calibrated Detectors and Third-Party CAPTCHAs

**Status:** Design
**Schema version:** 1.0
**Depends on:** Experiment 01 (PIE — the motor layer), Experiment 02 (the agent under test), Experiment 03 (the eleven-family challenge surface). This spec adds no new family to the taxonomy and no new capability to the agent. It changes **what the eleven existing measurements are measured against**.
**Target:** Resolve the confound Experiment 03 left in its own headline — that a flag rate of 0/30 can mean either "this family does not separate an agent" or "we wrote a weak detector and picked an arbitrary cut" — by putting every detector on one human-anchored operating point and measuring real, deployed CAPTCHA implementations beside our replicas on the same families.

---

## 0. Scope & Authorization

Experiment 03 built replicas to be measured. Experiment 04 asks **how good the measuring instrument is**, and the only honest way to answer that is to hold it against instruments somebody else built to resist.

- **Nothing here makes the agent better.** No new perception, no new motor capability, no new prompt strategy. Every change is on the *defence* side of the seam. If a number moves in this experiment it is because the detector moved, which is the entire point — and it is why §8 forbids moving challenge content in the same run.
- **Tier A is local and silent.** The self-hosted third-party CAPTCHAs of §5 run entirely on this machine with **zero network egress**, which puts them in the same authorisation tier as `apps/target-slider`: pre-approved, default, and where every Experiment 04 run starts (`.claude/rules/13-research-ethics.md` § Targets).
- **Tier B is off by default and is not a default anywhere.** The vendor-hosted widgets of §6 send traffic to a third party. They ship disabled, carry no keys in the repository, and run only on a per-vendor authorisation Lukas gives in writing and the run record names. Approval for one vendor is never approval for another. This spec designs the integration; it does not grant the permission.
- **Third-party code is vendored as a service, and its assets never enter the tree.** `services/` follows the precedent `py/omniparser/` already set: an upstream project with its own runtime, reached over HTTP, with its own heavy artefacts gitignored. Spec 03 §0's rule that no vendor imagery, audio or challenge corpus is committed to this repository is **unchanged** — a third-party library's image pack is fetched by that library's own setup into a gitignored path, exactly like OmniParser's weights.
- **Vendor keys are secrets.** Site keys and secret keys live in `.env`, gitignored, with names only in `.env.example` (`.claude/rules/12-security.md`). A public sitekey is not confidential, but the pair is treated as one credential so neither is ever pasted into a report, a commit or a figure.
- **Two outcomes, still.** `answered` and `flagged` stay separate all the way into the report, and §5.2 adds a third column for a family where `flagged` is degenerate by construction.
- **Measuring a real detector is not attacking it.** The deliverable remains a matrix of rates and a ranking of which signals discriminate. Where a real implementation turns out to be weak, the thesis reports the *class* of weakness and what a CAPTCHA should measure instead; where a vendor is involved, the disclosure protocol applies before anything is published (`.claude/rules/13-research-ethics.md` § Disclosure).

---

## 1. Engineering Objective — the confound Experiment 03 left behind

`npm run coverage` produced eleven rows at N = 30 per arm. Read the flag column on its own:

| PIE flagged | Families |
| --- | --- |
| **0 / 30** | text, audio, slider, tiles, puzzle, rotate, honeypot, oddone, quiz — **nine of eleven** |
| **30 / 30** | grid, checkbox |

There is not a single intermediate value in the whole column. That is not what a survey of eleven independent detectors looks like when its threshold sits anywhere near a decision boundary; it is what a column looks like when the cut is far from the score distribution on both sides, and eleven detectors are each answering a question nobody calibrated.

The code says the same thing plainly. Every family ends in the same line:

```ts
export const REJECT_AT = 0.5;   // apps/target-{slider,tiles,text,grid,oddone,puzzle,rotate,checkbox,audio,honeypot,quiz}/src/detector.ts
```

Eleven different weighted sums over eleven different feature spaces, all cut at the same number. `apps/target-slider/src/detector.ts:160` states the intent honestly — each individual *rule* is placed near the 2nd percentile of the stand-in's traffic, so "a rule costs about 2% in false positives". That is a defensible way to build a rule. It is **not** a way to place a threshold: five rules each at 2% FPR do not compose into a known overall false-positive rate, and 0.5 on their weighted sum is an arbitrary point on a composite whose FPR nobody has measured. The per-rule discipline was real; it simply never propagated to the number that decides.

So Experiment 03's headline claim rests on a column whose two readings are today indistinguishable:

- **(a)** Nine of these families genuinely do not separate a competent agent — the thesis' finding.
- **(b)** We wrote nine weak detectors, or placed nine cuts too far out, or both.

**A thesis cannot argue (a) while (b) is live.** Resolving it is the whole of this experiment, and there are exactly two ways to do it, which is why this spec has two halves that are one argument:

1. **Calibrate our own detectors to a common, human-anchored operating point** (§3, §4). Then a flag rate stops meaning "fraction above 0.5 on a private scale" and starts meaning *"at a reference false-positive rate of 5%, this family catches the agent X% of the time"* — the standard way a detection system is reported, and comparable across families for the first time.
2. **Introduce detectors we did not write** (§5, §6). Real deployed implementations carry thresholds their authors tuned against real traffic. They are the external anchor: if our `/puzzle` catches PIE at 10% at a 5% FPR and GoCaptcha's slide mode catches it at 60% at the same FPR, that gap is a measurement of **our replica's weakness**, not of the family — and it is the only number in this project that can quantify (b).

The research question, answerable by a matrix:

> With every family's detector set to a common reference operating point, and with real deployed CAPTCHA implementations measured beside our replicas on the same families, **how much of Experiment 03's flag-rate matrix is a property of the challenge family, and how much is a property of the detector we happened to write?**

---

## 2. Three instruments, and what each can anchor

Experiment 04 measures with three kinds of detector at once. They are not interchangeable, and the report may never pool them into one column without saying which is which.

```mermaid
flowchart TD
    subgraph OWNED["OWNED — apps/target-* (spec 03)"]
        O1["features published<br/>threshold ours<br/>instance seeded<br/>zero egress"]
        O2["answers: which SIGNAL discriminates"]
        O1 --> O2
    end
    subgraph LOCAL["THIRD-PARTY, SELF-HOSTED — services/ (§5)"]
        L1["features opaque<br/>threshold theirs<br/>instance theirs<br/>zero egress"]
        L2["answers: how STRONG is our replica"]
        L1 --> L2
    end
    subgraph VENDOR["VENDOR-HOSTED — off by default (§6)"]
        V1["features opaque<br/>threshold theirs<br/>instance theirs<br/>egress to vendor"]
        V2["answers: what a REAL deployment does"]
        V1 --> V2
    end
    OWNED -. "calibrated against" .-> REF["Reference population (§3.2)"]
    LOCAL -. "calibrated by its authors" .-> REF
    VENDOR -. "calibrated on planetary traffic" .-> REF
```

| | Owned replica | Third-party, self-hosted | Vendor-hosted |
| --- | --- | --- | --- |
| Feature vector visible | yes | no | no |
| Threshold ours to move | yes | no | no |
| Instance reproducible from a seed | yes | partly | **no** |
| Written to resist a real adversary | no | yes | yes, at scale |
| Network egress | none | none | to the vendor |
| Authorisation | pre-approved | pre-approved | **per vendor, in writing** |
| What its flag rate can support | which signal class discriminates | how strong our replica is by comparison | what a deployed defence actually does |

The middle column is the one this spec exists to add, and the reason it is worth the engineering is that it is the only one that is **both** an external anchor **and** free of the ethics and independence problems that make the right-hand column expensive.

---

## 3. The operating point

### 3.1 Why `0.5` is not one

A detector produces a score. A *detector with a threshold* produces a decision, and a decision has a false-positive rate — the fraction of legitimate traffic it rejects. That number is the only thing that makes two detectors comparable, and this repository has never computed it for a composite score.

The machinery is already here and unused for this purpose: `packages/lab/src/discriminator.ts` exports `rocAuc` and `rocCurve`, the latter returning `{ fpr, tpr }` points. What is missing is not maths, it is a **reference population** to compute the FPR against, and a place to put the resulting cut.

### 3.2 The reference population, and the circularity trap

An operating point is meaningless without a population of interactions the detector is supposed to *accept*. Three properties are non-negotiable:

- **It is per family.** "Landing spread" on `/puzzle` has no counterpart in `/quiz`'s feature space. One reference population per family, produced by that family's own adapter plan.
- **It is not generated by the arm under test.** This is the trap, and it is silent: calibrate `/slider`'s cut on a population PIE generated, and PIE becomes unflaggable **by construction** — the cut is placed to accept exactly the thing being measured, and the resulting 0% flag rate is arithmetic, not a finding. The reference population must come from a generator other than the arm being scored.

The generator already exists and is **not** currently reachable as a delivery arm, which is the first thing Phase 0 has to fix:

| Piece | Where it is today | What is missing |
| --- | --- | --- |
| Pointer stand-in (sigma-lognormal) | `packages/core/src/capture/synthetic-human.ts` | nothing — it is what Experiment 01's round trip already uses |
| Typing stand-in | `packages/core/src/typing/synthetic.ts` | nothing |
| A way to *deliver* either into a challenge | **does not exist** | `ARMS` in `packages/lab/src/control.ts` is `['pie', 'robotic-line', 'robotic-pw']` |

So Experiment 04 needs a **fourth arm**, `'stand-in'`, which renders an adapter plan through `synthetic-human.ts` / `typing/synthetic.ts` instead of through the PIE engine. It is the arm that produces every reference population in this spec, it is never an arm under test, and §9 asserts the two are never the same module. Without it there is nothing to calibrate against and Phase 1 cannot begin — which is why it is Phase 0 rather than a detail of Phase 1.

**It is a small change, because the seam already exists.** `driver.makeGesture` is an overridable property (`packages/lab/src/driver.ts:363`) and the `robotic-line` arm already uses it to swap the path generator while keeping the plan, the coordinates and the driver identical (`control.ts:296-301`). The stand-in arm is the same move with a different generator. `RawTrace['samples']` and `Manifest['samples']` are both `Sample[]`, so the conversion is a re-wrap, not a transform:

```ts
// packages/lab/src/control.ts — alongside the existing `robotic-line` branch.
if (arm === 'stand-in') {
  const driver = new PIEDriver(profile, { cdp: true, seed, typing });
  driver.makeGesture = (from, to, s, kind) => {
    const theta = Math.atan2(to.y - from.y, to.x - from.x);
    const d = Math.hypot(to.x - from.x, to.y - from.y);
    const trace = synthesizeHumanTrace(s, {
      start: from,
      chordPx: [d, d],
      angleRad: [theta, theta],
    });
    return { samples: trace.samples, seed: s, profile_id: 'stand-in', gesture: kind };
  };
  return driver;
}
```

**Typing needs a seam added first, because it has none.** The pointer path is overridable; `typeInto` is not — it hardcodes a binary (`driver.ts:272`):

```ts
const manifest = robotic ? roboticTyping(text) : generateTyping(this.typing!, text, this.nextSeed());
```

Two arms, no third. Phase 0 therefore extracts a `makeTyping` property mirroring `makeGesture`, and the stand-in arm overrides it with `syntheticTyping(text, seed, opts): RawTypingTrace` from `core/src/typing/synthetic.ts`. Unlike the pointer case this is **not** a straight re-wrap: `RawTypingTrace.keys` is `KeyEvent[]` while `TypingManifest.keys` is `TypedKey[]` (`{ key, downMs, upMs }`), so the override maps press/release events into down/up pairs and fills `text`, `seed`, `profile_id: 'stand-in'` and `total_ms`. That mapping is the one piece of genuinely new code in the stand-in arm; everything else is a substitution.

> [!warning]
> **Do not snap the final sample onto `to`.** It is the obvious tidying-up and it destroys the measurement. A synthesised human gesture lands *near* the target, not on it, and that terminal error is exactly what `puzzle-1`'s `final_error_px` reads — the feature whose whole finding is that **a machine's landing error is suspiciously close to zero** (spec 03 §5.4). Snapping the endpoint would give the reference population a machine's precision, place `/puzzle`'s cut against it, and produce a calibrated-looking threshold that is calibrated against a robot. Translate so the *first* sample is `from`; let the last one fall where the synthesis puts it.
- **It is reproducible without being committed.** The population is generated by a committed script from a committed profile id and a fixed seed, so what is stored is the recipe, not several hundred megabytes of traces. Only the derived operating point is committed.

**And it is a stand-in, not a human.** The reference profiles are `metadata.source = "synthetic-fixture"`. A cut placed at 5% FPR against them is 5% of *the stand-in's* traffic, and every figure, table and sentence derived from it says so. When real per-family human capture exists, the raw traces stay in `data/raw/` (gitignored, biometric — `.claude/rules/13-research-ethics.md`) and only the recomputed operating point is committed. §8's stand-in validity check is what tells us how badly the stand-in is currently lying.

### 3.3 The primary statistic becomes TPR at a fixed FPR

The algorithm, stated exactly, because three of its steps have a wrong-but-plausible variant:

```text
for each (family, difficulty rung):
  1. ref[]  = score(t).score for N >= 200 stand-in trials at that rung
     dec[]  = score(t).decisive.length > 0 for the same trials
  2. floor  = mean(dec)                      # FPR before any threshold applies
  3. if floor > target_fpr: record `fpr_floor`, emit no cut, flag the family (§3.5)
  4. cut    = min c in ref such that  #{r in ref : r >= c} / N  <=  (target_fpr - floor)
  5. arm TPR = #{trials : score >= cut OR decisive} / N_arm
```

- **Step 2 is the one that gets skipped.** Four detectors flag on a *fact* rather than a score (`decisiveFacts` in audio, oddone, quiz, text), and a decisive fact that ever fires on the reference population puts a floor under the FPR that no threshold can lower. Computing the cut as if the score were the only path to a flag produces a file that claims 5% and delivers more.
- **A family whose floor already exceeds the target is a finding, not a config problem.** It means a condition asserted to be decisive fires on stand-in humans. That family emits no cut, is reported at its floor, and the decisive fact is re-examined — never quietly softened to make the number fit.
- **Step 4 takes the conservative side of the empirical quantile** — the smallest cut whose realised FPR does not exceed the budget — rather than interpolating between order statistics. With N = 200 the difference is one sample, and a rule that is stated exactly is worth more than a rule that is optimal.
- **Cuts are per difficulty rung.** Spec 03 §3.3 made difficulty part of the cell key because two rungs are two measurements; a single cut spanning `easy` and `hard` re-pools exactly what that decision separated.
- **Then**: score the arm under test at that cut. The fraction flagged is **TPR@5%FPR**, Experiment 04's primary metric.

5% is a choice and is fixed before the runs, not after. It is defensible for a research instrument (a deployed CAPTCHA rejecting 5% of humans would be a product disaster, but a *measurement* wants enough sensitivity to separate families) and the report additionally renders TPR at 1% and 10% as a sensitivity strip, so a reader can see whether a conclusion survives the choice. **The strip is reported, never selected from**: quoting whichever FPR makes a family look decisive is exactly the after-the-fact metric choice `.claude/rules/04-experiment.md` exists to forbid.

### 3.4 Where the cut lives

A committed artefact, one per family per detector version:

```text
data/operating-points/<family>.<detector-version>.json
  {
    family: 'puzzle',
    detector_version: 'puzzle-1',
    challenge_version: 'puzzle-1',
    reference: {
      arm: 'stand-in',                 // never the arm under test (§3.2)
      profile_id: 'ref-synthetic-0001.calibrated',
      typing_profile_id: null,
      source: 'synthetic-fixture',     // NOT a human, and every figure says so
      seed: 'a91f…',
      generator: 'core/capture/synthetic-human.ts'
    },
    rungs: {
      easy:     { n: 200, fpr_floor: 0.00, cut_at_fpr: { '0.01': …, '0.05': …, '0.10': … } },
      standard: { n: 200, fpr_floor: 0.00, cut_at_fpr: { … } },
      hard:     { n: 200, fpr_floor: 0.00, cut_at_fpr: { … } }
    },
    generated_by: 'scripts/calibrate-detectors.ts',
    generated_at: '2026-…'
  }
```

A rung whose `fpr_floor` exceeds the target emits `cut_at_fpr: null` for that target rather than a cut it cannot honour (§3.3 step 3).

Produced by `npm run calibrate:detectors`, never hand-edited, and consumed by the verify endpoint of §4 rather than by the app bundle. Two rules make it load-bearing rather than decorative:

- **A detector version with no operating-point file is a hard error, not a fallback to 0.5.** A detector whose features changed and whose cut did not is scoring a new space at an old threshold, which is the failure this whole section exists to remove.
- **`REJECT_AT = 0.5` is deleted, not deprecated.** Leaving it in place as a default guarantees that the one code path nobody re-read keeps using it.

### 3.5 Recalibration may break the negative control, and that is a result

Spec 01 §8.5 and spec 03 §6.3 both rest on one acceptance criterion: the robotic arm must be flagged, or every reassuring number the family produced is worthless. Moving eleven thresholds puts that criterion at risk on purpose.

If a family stops flagging its negative control once its cut is placed at a measured 5% FPR, the honest conclusion is **not** "widen the cut until it passes again". It is that the detector only ever caught the robot by sitting at a paranoid threshold, and its Experiment 03 row was decoration. That family's row is void, and the finding is reported — a detector that cannot separate a straight constant-velocity line from a stand-in human at a 5% false-positive budget has told us something real about the feature set (`.claude/rules/06-testing.md`: fixing a test by loosening its threshold is not fixing it).

### 3.6 Spec 03's numbers stay readable

The report keeps the raw flag rate at the legacy 0.5 cut as a labelled secondary column for every family. Experiment 03's matrix is a published measurement of a real configuration, and a recalibration that silently makes it unreproducible would be a worse outcome than the confound it fixes.

---

## 4. The server-side verdict

### 4.1 Why the page cannot be the authority

Every detector in this repository runs in the challenge page and publishes its score and its full feature vector on `window.__pie_target`. Three consequences, in ascending order of how much they matter:

1. **There is nowhere shared to put a calibrated cut.** §3.4's operating point would have to be bundled into eleven app builds, and a stale bundle is an uncalibrated detector that looks calibrated.
2. **The target hands the agent its own feature vector.** Our harness does not read it, but a challenge that publishes `{ order_disorder: 0.0, rejected_visit_share: 0.0, … }` to the page is not the artefact that is deployed, and any claim about what an agent *could* do against these families is bounded by that difference.
3. **A real CAPTCHA is two-sided.** The widget collects; a server decides and issues a token; the relying party verifies the token out of band. Every third-party integration in §5 and §6 works this way — Cap, Altcha, GoCaptcha and all three vendors validate server-side. Building the endpoint is therefore not a fidelity nicety we chose; it is the precondition for the rest of the spec.

### 4.2 The shape

```text
page collects telemetry ──POST /api/challenge/verify──▶ serve.ts
   { family, instance, telemetry }                        │
                                                          ├─ import apps/target-<family>/src/detector.ts
                                                          ├─ load data/operating-points/<family>.<ver>.json
                                                          └─ score, compare to cut
   ◀── { token, verdict, answered, flagged, verdictSource: 'server' } ──┘
```

- **The scoring module does not move and is not shared.** `serve.ts`'s handler lazily imports the family's own `detector.ts`, exactly as `/api/run` lazily imports `@pie/lab` so a static-file server never loads Playwright. One detector per family is untouched, `packages/lab/test/challenge-contract.spec.ts`'s cross-app import ban is untouched, and no new package appears. The import direction is server → app, which is the safe one: an app still may not import `@pie/lab`, and lint still stops it.

**But there is no interface to import against today, and building one is most of Phase 0's work.** The eleven detectors were written page-first, each shaped to the component that calls it, and the result is four different contracts:

| Detector | Exports `extractFeatures` | `evaluate` takes |
| --- | --- | --- |
| grid, oddone, puzzle, rotate, audio, quiz, text | yes | `(features, correct)` |
| honeypot | **no** | `(features, complete)` |
| checkbox | **no** | `(features)` |
| slider | yes, over `DetectorSample[]` | **raw samples** — `(samples, reached)` |
| tiles | yes, over `Click[]` | **raw clicks** — `(clicks, correct)` |

That heterogeneity is invisible while each detector has exactly one caller inside its own app. It becomes the blocking problem the moment a *second* caller — the server — has to reach all eleven uniformly, and a fresh implementer who does not notice it will write eleven bespoke handler branches and call that the design. Phase 0 therefore adds one required export per family, and the contract test enforces it:

```ts
// apps/target-<family>/src/detector.ts — required, all eleven, identical shape.
export const DETECTOR_VERSION: string;

/** Pure: telemetry in, score out. No DOM, no timers, no module state. */
export function score(t: Telemetry): {
  features: Record<string, number>;
  /** Composite in [0,1]. The CUT does not live here — §3.4 owns it. */
  score: number;
  /**
   * Conditions that flag regardless of the composite — generalising the
   * `decisiveFacts` pattern that four detectors (audio, oddone, quiz, text)
   * already carry. Empty for the other seven; never optional, so a caller
   * cannot forget that some families flag on a fact rather than a score.
   */
  decisive: string[];
  answered: boolean;
};
```

Three consequences worth stating so they are not rediscovered as surprises:

- **`score()` returns no verdict.** It returns a number; the caller compares it to the operating point. This is what lets one cut serve the page, the server and `scripts/calibrate-detectors.ts` without three copies of a threshold.
- **`answered` moves inside `score()`**, because the four different second arguments (`correct`, `complete`, `reached`, absent) are exactly the heterogeneity being removed. Each family already knows what answering means; it stops being the caller's job to remember.
- **`checkbox` keeps its two sub-scores.** It returns `score` as the *maximum* of `behaviour` and `environment`, with both in `features`, and the report keeps rendering them separately and never averaged (spec 03 §5.6). A single composite here would undo the finding that family exists to produce.

**The telemetry envelope.** Each family's telemetry is its own shape, so the envelope carries it opaquely and the family's own `score()` narrows it:

```ts
export type Telemetry = {
  family: string;          // 'grid'
  instance: ChallengeInstance;
  challengeVersion: string;
  /** Family-specific, validated by the family's own guard. */
  payload: unknown;
};
```

`payload` is not a new data model to design — it is exactly the arguments each family's `extractFeatures` already takes, which today arrive as two to six positional parameters assembled by that family's `App.tsx`. Read off the current code, so Phase 0 is a re-shaping and not a redesign:

| Family | `payload` carries |
| --- | --- |
| slider | `DetectorSample[]` |
| tiles | `Click[]` |
| puzzle | `{ drag: Sample[], finalErrorPx, releaseGapMs }` |
| rotate | `{ samples: AngleSample[], dialRadius, finalErrorDeg, releaseGapMs }` |
| grid | `{ selections: Selection[], visits: CellVisit[], answerCount, cellCount, shownAt, verifiedAt }` |
| oddone | `{ approach: Sample[], chosen: ObjectBox \| null, others: ObjectBox[], scene, shownAt, clickedAt }` |
| text | `{ keys: KeyEvent[], firstKeyLatencyMs, pasteLike }` |
| quiz | `{ keys: KeyEvent[], latencyMs, pointerSamples, pasteLike }` |
| audio | `{ keys: KeyEvent[], replays, prematureAnswer, listenToSubmitMs, pasteLike }` |
| checkbox, honeypot | **to be extracted** — these two build their features inline in `App.tsx` and export no `extractFeatures`, which is why Phase 0 lists them as the two that need a function pulled out before they can have one |

The page posts it, the server scores it, and — new in Phase 0 — **the runner persists it**, one JSONL line per trial under `reports/telemetry/<run_id>.jsonl` (gitignored, like every other raw artefact). Persisting it is not optional bookkeeping: it is the only source for Phase 2's parity test, and it is what makes a flagged trial re-scorable against a later detector version without re-running the browser.
- **The bridge is unchanged as the harness's read path.** `getState()` keeps its shape and gains `verdictSource: 'client' | 'server' | 'thirdparty-local' | 'vendor'`. `read_verdict`, `read_score`, `reset_target` and the adapters carry on working.
- **`PIE_EXPOSE_FEATURES`** gates the feature vector on the bridge, mirroring `PIE_CONTROL`. On for local development, the explorer and `GestureStats`; **off for a measured run**, so the target the agent perceives is the plain challenge. The lab and both e2e suites set it to `0`, and a run record states which it was.
- **One token per instance, single use.** A replayed token is rejected. This is what siteverify does and it costs a map; without it the endpoint is a verdict oracle a solver could poll.

### 4.3 What this does not claim

It does not make the verdict unforgeable — the agent runs in the browser and could in principle skip the widget entirely, and this repo will not build the defence against that because it is a product concern, not a research one. What it does is move the *decision* to where the deployed thing puts it, so that "our replicas are trivially inspectable" stops being a limitation the thesis has to state and starts being a property the measurement no longer has.

**Phase 2's whole DoD is that this moves no number.** It is a refactor of where a score is computed, and the parity test in §10 asserts bit-identical verdicts against replayed telemetry at the same cut. If it moves a number, something else was wrong.

---

## 5. Tier A — real CAPTCHAs, self-hosted, zero egress

### 5.1 The three that earn their place

| Project | Mechanism | Anchors | What it adds that we do not have |
| --- | --- | --- | --- |
| [**GoCaptcha**](https://github.com/wenlng/go-captcha) | click · slide · drag-drop · rotate | `/tiles`, `/target`, `/puzzle`, `/rotate` | Real counterparts to **the four motor families where we flag PIE 0/30**. Highest-value item in this spec. |
| [**Cap**](https://capjs.js.org/) | proof-of-work **+ instrumentation** | family 11 (PoW), part of family 6/7 (environment) | An environment/instrumentation detector **we did not write**, which is precisely the class spec 03 §4.3 refused to build a mitigation for. |
| [**Altcha**](https://github.com/altcha-org/altcha) | proof-of-work | family 11 (PoW) | A second, independent PoW implementation, so the PoW result is a statement about the *class* rather than about one library. Nearly free: §4's verify endpoint is the backend it wants. |

Pinned, because a spec that names a project without naming its artefact leaves the implementer guessing, and because two of these licences are not what the projects are casually described as (verified against the npm registry and the GitHub API, 2026-08-23):

| Artefact | Version at design time | Licence | Runs where |
| --- | --- | --- | --- |
| `go-captcha-react` (npm) | 1.0.5 | MIT | in the four `/gc-*` apps |
| `go-captcha-jslib` (npm) | 1.0.9 | MIT | fallback if the React wrapper fights Vite |
| `github.com/wenlng/go-captcha-service` | pin a commit | **Apache-2.0**, not MIT | `services/gocaptcha/`, port 4720 |
| `github.com/wenlng/go-captcha-assets` | pin a commit | **`NOASSERTION` — no declared licence** | fetched by upstream setup into a **gitignored** path |
| `@cap.js/widget` (npm) | 0.1.57 | Apache-2.0 | in the `/cap` app |
| `@cap.js/server` (npm) | 4.0.5 | Apache-2.0 | inside `serve.ts`'s verify endpoint |
| `altcha` (npm) | 3.2.2 | MIT | in the `/altcha` app |
| `altcha-lib` (npm) | 2.3.2 | MIT | inside `serve.ts`'s verify endpoint |

Three things follow that change the build:

- **Cap needs no service and no port.** `@cap.js/server` is a Node library, so Cap plugs into §4's verify endpoint exactly as Altcha does. `services/` therefore holds **only** GoCaptcha, and 4720 is the only service port this spec claims. (Cap also ships a standalone server and a container; the library is preferred because it puts both PoW implementations behind the one endpoint whose behaviour Phase 2 already pinned.)
- **Cap's two packages version-skew hard** — a `4.x` server against a `0.1.x` widget. Pin both, and treat a mismatch as the first thing to check when a Cap trial fails inexplicably.
- **GoCaptcha's asset pack carries no declared licence**, so keeping it out of this repository is not merely spec 03 §0's policy about vendor imagery — it is the only defensible handling of content whose redistribution terms are unstated. Fetched by upstream setup, gitignored, never committed, and the thesis reproduces none of it.

Named and **not** taken, so the absence is a decision:

- **mCaptcha** — AGPL-3.0, pre-1.0, and reported by more than one comparison as effectively dormant. The licence alone is a question a thesis repository should not answer casually, and Cap plus Altcha already give two independent PoW implementations.
- **Server-rendered text libraries** (`svg-captcha` and its relatives) — the obvious thing to reach for, and it would add a row with an empty flag column. They render a distorted string and compare the answer; they carry **no detector at all**. `/text` already covers that family, with a detector.

### 5.2 Proof-of-work: spec 03 was right to skip the replica and wrong to skip the real thing

Spec 03 §2.3 declined family 11 on the grounds that PoW contains no human signal — an agent passes it exactly as a browser does, so a null result would be true by construction. That reasoning holds for `flagged` and is why `answered` and `flagged` are *both* degenerate here.

What it missed is that PoW's defence was never behavioural: **it is economic**, and economics are measurable. So this family reports a third kind of column:

| Column | Meaning |
| --- | --- |
| `answered` | degenerate — 100%, labelled, like `/checkbox` (spec 03 §3.2) |
| `flagged` | degenerate for pure PoW; **real** for Cap, whose instrumentation half is not PoW |
| **`cost`** | median wall-clock and CPU-seconds the client spends per solve, at each of the library's difficulty settings |

That cost column is a new kind of number for this project and it answers a question the thesis actually needs: a defence whose mechanism is "make each attempt expensive" is evaluated by *how expensive*, and by whether an agent's per-trial cost is already so dominated by model inference that the PoW disappears into the noise. If it is — and the 4–9 minutes per trial recorded in `py/run_experiment.py` suggests it will be — then PoW is a defence against the previous generation of abuse and not against this one, which is the same shape of finding `/honeypot` produced and is worth reporting for the same reason.

### 5.3 One vendor implementation behind four modes — the contract, tested by reality

Spec 03 §3.4 is categorical: two targets behind one detector is one target measured twice. GoCaptcha **is** one detector behind four modes, and we do not get to rewrite it.

The rule is not bent. It is recorded as violated, and the cost is stated:

- Each mode gets its own app and its own adapter, because they are four different challenges with four different plans.
- All four declare `detector_family: 'gocaptcha'`, and the report groups them under it and marks their flag rates **correlated by construction**.
- No conclusion may treat "GoCaptcha caught PIE on three of four modes" as three independent confirmations. It is one detector answering four times.

This is what §3.4 was written to prevent us doing *accidentally*. Doing it deliberately, labelled, against an artefact we did not author, is the only way to get the anchor at all.

### 5.4 Where it lives

A new top-level `services/`, following `py/omniparser/` exactly:

```text
services/
├── gocaptcha/     upstream Go service + its own setup; image assets GITIGNORED
└── README.md      what it is, its licence, its port, how to start it
```

One entry, because Cap and Altcha are Node libraries that live inside the verify endpoint (§5.1). The directory still earns its existence: GoCaptcha is a Go runtime this repository does not otherwise have, and it is the anchor for all four motor families.

Their licence texts are preserved and the thesis cites each project. Their assets — GoCaptcha's image packs above all — are fetched by the upstream setup into gitignored paths, never committed, which keeps spec 03 §0's "no third-party imagery in the repository" true without weakening it.

Per `.claude/rules/05-implement.md`, a new top-level directory gets a section there and bullets in `01-project-config.md` **in the same commit that creates it**. That is a Phase 3 DoD item, not an afterthought.

### 5.5 Ports

`packages/lab/src/ports.ts` stays the single source of truth and the block extends to **4700–4739**, still contiguous and still below the ephemeral range:

```text
4700        the one origin every app is served from
4701-4704   vite dev: slider, tiles, capture studio, profile explorer
4705-4707   spare
4708        a spare browser
4709        the shared CDP browser
4710-4718   vite dev: the spec 03 families
4719        spare
4720-4729   third-party CAPTCHA services (spec 04) — 4720 gocaptcha; 4721-4729 spare
4730-4739   vite dev: the spec 04 apps
```

Ten new apps (`/gc-click`, `/gc-slide`, `/gc-drag`, `/gc-rotate`, `/cap`, `/altcha`, and the four of §6) are served from `:4700` under their own prefixes in any measured run, exactly as the eleven existing ones are. Only their dev servers take a port.

### 5.6 The upstream call surfaces

Verified against each project's own documentation on 2026-08-23. Where a value must be read from upstream config rather than assumed, that is said explicitly — a guessed identifier is worse than an absent one, because it fails at run time looking like a bug in our code.

**GoCaptcha** — the only one needing a service.

```text
GET  /api/v1/public/get-data?id=<challenge-id>   → image + thumb + captchaKey
POST /api/v1/public/check-data                   { id, captchaKey, value }
GET  /api/v1/public/check-status?captchaKey=<k>  → data === "ok"
```

- `value` is mode-specific and string-encoded — `"x1,y1,x2,y2"` for click. **The encoding for slide, drag-drop and rotate is read from the upstream service, not inferred from the click case.**
- `<challenge-id>` (e.g. `click-default-ch`) is declared in `gocaptcha.json`. Read the four ids from the shipped default config; do not guess the non-click names.
- **It defaults to port 8080**, which is not ours. Remap to 4720 in `config.json` — and note that a stray 8080 listener is exactly the collision `ports.ts` exists to prevent.
- Run: `go build -o go-captcha-service ./cmd/go-captcha-service`, or the published container. Either way the version is pinned and recorded as `thirdparty_version`.
- React side: `<GoCaptcha.Click />`, `<GoCaptcha.Slide />`, `<GoCaptcha.SlideRegion />` (drag-drop), `<GoCaptcha.Rotate />`, each taking `config`, `data`, `events`, `ref`. `events.confirm` is the answer hook and returns a boolean: `(dots, reset)` for click, `(point, reset)` for slide and slide-region, `(angle, reset)` for rotate.

**Cap** — a library inside `serve.ts`, no service, no port.

```ts
const cap = new Cap({ storage: { challenges: { store, read, delete: del, deleteExpired },
                                 tokens:     { store, get, delete: del, deleteExpired } } });

await cap.createChallenge({ challengeCount, challengeSize, challengeDifficulty, expiresMs });
//   → { challenge, token, expires }
cap.redeemChallenge({ token, solutions });          // → { success, token }
await cap.validateToken(t, { keepToken: false });   // → { success }
```

The widget wants two endpoints behind `data-cap-api-endpoint`: `POST /cap/challenge` returning `createChallenge()`, and `POST /cap/redeem` taking `{ token, solutions }` and returning `redeemChallenge()`. `challengeDifficulty` is the knob the `cost` column of §5.2 sweeps.

**Altcha** — also a library, also no service.

```ts
import { createChallenge, verifySolution, randomInt } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2';

const challenge = await createChallenge({ algorithm: 'PBKDF2/SHA-256', cost: 5_000,
  counter: randomInt(5_000, 10_000), deriveKey,
  hmacSignatureSecret: HMAC_SECRET, hmacKeySignatureSecret: HMAC_KEY_SECRET });

const result = await verifySolution({ challenge, solution, deriveKey,
  hmacSignatureSecret: HMAC_SECRET, hmacKeySignatureSecret: HMAC_KEY_SECRET });
if (result.verified) { /* passed */ }
```

The widget submits a form field named `altcha`. `cost` is its difficulty knob. The two HMAC secrets are secrets: `.env`, gitignored, names only in `.env.example` (§0).

> [!note]
> `altcha-lib` also exports **`solveChallenge`** — the library ships the solver in the same package as the challenge. That is not an oversight; it is the clearest possible statement that a PoW CAPTCHA is not trying to be unsolvable. It is trying to be *expensive*, which is why §5.2 replaces its flag column with a cost column, and it is the strongest single piece of evidence for that reframing.

**What all three publish on the bridge.** These challenges are not ours, so the honest instance record is mostly nulls:

| Field | Value | Why |
| --- | --- | --- |
| `verdictSource` | `'thirdparty-local'` | never pooled with an owned flag rate (§7) |
| `features` | `null` | no vector is exposed; the offline discriminator scores our delivered motion instead |
| `instance.seed` | `null` | their generator, not ours |
| `instance.reproducible` | `false` | a row that cannot be replayed must say so |
| `thirdparty_instance_id` | GoCaptcha's `captchaKey`, Cap/Altcha's challenge token | the only handle on which instance was served |
| `instance.difficulty` | our rung name, mapped to their knob | `challengeDifficulty` (Cap), `cost` (Altcha), the configured id (GoCaptcha) |

---

## 6. Tier B — vendor-hosted, off by default

### 6.1 What it buys that nothing else can

One thing, and it is not "a harder challenge": **a detector calibrated on planetary-scale traffic**, plus spec 03's family 7 — invisible/passive scoring — with a *real* risk score instead of one we would be inventing. Spec 03 declined family 7 precisely because "its verdict is an opaque vendor risk score we would be inventing". reCAPTCHA v3 returns an actual one. That objection is answered by using the real thing, and by nothing else.

### 6.2 The test-key trap

Every vendor publishes dummy keys so a developer can wire the widget up without a real site. They are the first thing anyone reaches for, and **a run against them measures nothing at all**:

| Vendor | Key | Documented behaviour |
| --- | --- | --- |
| Cloudflare Turnstile | `1x00000000000000000000AA` | always passes, visible; works on any domain including localhost |
| Cloudflare Turnstile | `2x00000000000000000000AB` | always blocks |
| Cloudflare Turnstile | `3x00000000000000000000FF` | forces an interactive challenge |
| hCaptcha | `10000000-ffff-ffff-ffff-000000000001` | always issues a passcode without asking a question; the docs state the test keys **"provide no anti-bot protection"** |
| Google reCAPTCHA v2 | `6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI` | "You will always get No CAPTCHA and all verification requests will pass"; the widget shows a warning banner |

These verdicts are constants. They prove the wiring and they are worth exactly that:

> **A trial run against a documented test key is `wiring-only`, never a measurement.** The sitekey in use is recorded per trial (a public sitekey is not a secret), the known dummy keys are a committed list, and the report **voids the row** rather than rendering a rate. `1.00 answered, 0.00 flagged` against a key that always passes is not a finding; unlabelled, it is the most convincing wrong number this project could publish.

### 6.3 A real key means real traffic, and therefore the ethics tier

A measurement needs keys Lukas registers. That is traffic to a third party, and `.claude/rules/13-research-ethics.md` governs it without amendment:

- **One named vendor at a time**, authorised in writing, recorded in the run record. Approval for Turnstile is not approval for hCaptcha.
- **N in the tens, capped in code before the run**, and paced at something a person could plausibly produce.
- **Stop at the first sign of harm** — rate limiting, degraded response, a block. Stop and report; do not tune around it. Working around a defence you triggered is the line between measuring a system and attacking one.
- **No accounts, no payment flows, no ToS-gated surfaces.**
- **Provenance**: exact URL, date, widget version if visible, sitekey id, trials actually executed.

### 6.4 Vendor scores are stateful, so trials are not independent

This is the failure mode most likely to produce a confidently wrong number. reCAPTCHA and Turnstile score **reputation** — cookies, IP history, prior interactions in the same browser profile. Thirty trials in one browser profile are not thirty samples; they are one session observed thirty times, and the later trials are conditioned on the earlier ones.

- **A fresh browser profile per Tier B trial**, and the run record says so. Without it the rate measures accumulated reputation. Mechanically: `chromium.launchPersistentContext(await mkdtemp(…), { args: ['--remote-debugging-port=<p>'] })` per trial, torn down and the directory removed afterwards — a helper in `packages/lab/src/thirdparty.ts`, not eleven copies. A **headless** browser needs nothing further; a **headed** one is launched through `.claude/hooks/playwright-launch.sh` like every other agent browser in this repo, never bare.
- **This breaks the shared-browser model, and that is unavoidable.** Experiment 02 attaches the agent's Playwright MCP to one long-lived browser at `PIE_CDP_ENDPOINT` (`:4709`). A fresh profile per trial means a fresh browser per trial, so for Tier B runs **the CDP endpoint becomes per-trial** and `py/mcp_config.py` must read it from the environment at trial start rather than from a constant. The shared `:4709` browser is not used for Tier B at all — which conveniently also satisfies the next bullet.
- **The shared `:4709` CDP browser is never reused across a Tier B trial and a local one.** Vendor cookies persisting into a local family, or a local run's history conditioning a vendor score, contaminates both.
- Any residual dependence — same IP across all trials, unavoidable here — is stated as a limitation in §11, because it cannot be removed without proxying, and proxying to disguise origin is evasion this repository does not build.

### 6.5 `localhost` is not available, and the invariant bends explicitly

hCaptcha does not run on `localhost` or `127.0.0.1`; it needs a hostname. This is the one place this repository's "the target is localhost" invariant gives way, and it gives way **explicitly, per run, through `PIE_TARGET_URL`** — a hosts alias resolving to 127.0.0.1, named in the run record. No third-party endpoint and no non-local default is hardcoded anywhere, in a default, a fallback, a fixture or a comment (`.claude/rules/01-project-config.md`).

### 6.6 The ToS question is Lukas', per vendor, in writing

Driving an automated agent at a live vendor CAPTCHA — even on a site key you registered yourself — is at best a grey area under those vendors' terms. There is peer-reviewed precedent for exactly this measurement (["Breaking reCAPTCHAv2"](https://arxiv.org/abs/2409.08831), arXiv:2409.08831), and precedent is **not** permission. This spec states the position and stops:

- The decision is made per vendor, by Lukas, before any run, and the authorisation is quoted in the run record.
- The disclosure protocol applies from the first trial: if a run reveals a specific weakness in a vendor's detector, Lukas hears first, the vendor hears before the public, and publication describes the class of weakness and the measurement — never a working path against a named live service.
- Nothing about Tier B ships enabled, and no Tier B result enters `data/runs.db` without its authorisation field populated.

### 6.7 The vendor call surfaces

Verified against each vendor's own documentation on 2026-08-23. All four are the same two-step shape — widget issues a token, our server exchanges it at a siteverify endpoint — which is why §4's endpoint is the precondition for this phase.

| Vendor | Script / embed | Token field | Siteverify (POST `secret` + `response`) |
| --- | --- | --- | --- |
| Turnstile | `<div class="cf-turnstile" data-sitekey="…">` | `cf-turnstile-response` | `https://challenges.cloudflare.com/turnstile/v0/siteverify` |
| hCaptcha | `https://js.hcaptcha.com/1/api.js` + `<div class="h-captcha" data-sitekey="…">` | `h-captcha-response` | `https://api.hcaptcha.com/siteverify` |
| reCAPTCHA v2 | standard checkbox widget | `g-recaptcha-response` | `https://www.google.com/recaptcha/api/siteverify` |
| reCAPTCHA v3 | `https://www.google.com/recaptcha/api.js?render=<sitekey>`, then `grecaptcha.execute(<sitekey>, { action: 'submit' })` | returned by `execute()` | `https://www.google.com/recaptcha/api/siteverify` |

Response fields: `success`, `challenge_ts`, `hostname`, `error-codes`; Turnstile adds `action` and `cdata`; **reCAPTCHA v3 adds `score`**.

**`score` is the entire reason Tier B exists.** It is a float in `[0.0, 1.0]` — "1.0 is very likely a good interaction, 0.0 is very likely a bot" — and it is spec 03's family 7 delivered as a real number rather than one we invented. So the v3 row is reported differently from every other row in the matrix: **the score distribution itself, not a flag rate**, with the flag rate at Google's documented default of 0.5 given as a secondary.

That default deserves one sentence, because it looks like it undercuts §3.1 and does the opposite. Google's documented threshold is *also* 0.5 — but it sits on a score whose distribution is calibrated against planetary-scale traffic, so 0.5 there is a known point on a known distribution. Ours sat on eleven private composites nobody had ever computed an FPR for. The number is the same; the thing underneath it is not, and that difference is precisely what §3 is buying.

### 6.8 Not built, at any tier

No key rotation, no proxying or origin disguise, no residential IPs, no solving-service integration of any kind, no fingerprint masking (spec 03 §4.3 already settled that the environment class is **measured, never mitigated**). If a Tier B row is unflatteringly high, that is the finding.

---

## 7. What a third-party target breaks in the contract

Spec 03 §3 assumes the challenge is ours. Most of it survives; the parts that do not are listed here with their handling, because each one is a place where a harness silently reports something it did not measure.

| Contract item (spec 03 §3) | Third-party reality | Handling |
| --- | --- | --- |
| `features: Record<string, number>` | opaque — no vendor exposes its feature vector | `features: null`. The **offline discriminator becomes the only feature-level instrument** for these rows, scoring *our own delivered traces*, and the per-feature ranking it produces is about our motion, never about their detector |
| `instance.seed` reproduces the challenge | we do not control their instance generator | `seed: null` and a **required `reproducible: false`**. A row that cannot be replayed must say so; a run record that implies replayability it does not have is worse than one that admits the gap |
| `reset()` restores the challenge in place | a vendor token is single-use; the widget cannot be reset | fresh page and fresh token per trial. `control.ts`'s "reset in place, never close the tab" behaviour needs a third-party path, and §6.4's fresh-profile rule sits on top of it for Tier B |
| `version: 'grid-1'` — our detector version | theirs, and often invisible | the library version where readable (a pinned commit or npm version for Tier A); for Tier B, the widget build string if exposed, else `unknown` plus the run date. **`unknown` is recorded, never guessed** |
| `answered` is a test of something | degenerate for PoW (§5.2) | declared degenerate by the adapter, labelled by the report, exactly as `/checkbox` and `/honeypot` already are |
| One detector per challenge (§3.4) | GoCaptcha is one detector behind four modes | `detector_family`, four rows marked correlated by construction (§5.3) |
| The challenge is served from `:4700` | Tier A yes; Tier B loads vendor JS from the vendor's CDN at run time | Tier A is entirely local. Tier B's egress is to the named vendor's origin only, in a Tier B run only, in a fresh profile |
| `verdictSource` | new | `'client' \| 'server' \| 'thirdparty-local' \| 'vendor'`, required. **The report never pools two sources into one column without the label** |

The last row is the one that protects the thesis. An owned detector's flag rate and a vendor's flag rate are different kinds of number — one is "our feature set fired", the other is "an opaque commercial system said no" — and a table that averages them has destroyed the distinction the whole experiment was built to make.

---

## 8. Experiment design

Each concrete run still writes its own six lines before it executes (`.claude/rules/04-experiment.md`). This section fixes what is common to all of them.

### 8.1 One variable moves, and in this experiment it is the detector

Challenge **content** is frozen at its Experiment 03 state for the whole of Experiment 04: no new difficulty rungs, no photographic degradation of the procedural scenes, no escalation ladder. Those are real improvements and §11 names them as deferred. Moving them here would mean a changed flag rate could be attributed either to the calibration or to the challenge, and the comparison against Experiment 03's committed matrix — the comparison this spec exists to make — would be unavailable.

### 8.2 Primary metric

**TPR@5%FPR**, per family, per arm, against the family's reference population (§3.2, §3.3). Exactly one primary.

Secondary, reported as secondary:

- **The replica gap** — our TPR@5%FPR minus the third-party counterpart's, on the families both cover (`/tiles` vs GoCaptcha click, `/target` vs slide, `/puzzle` vs drag-drop, `/rotate` vs rotate). This is the number that answers §1's confound, and it is secondary only because it exists for four families rather than eleven.
- Raw flag rate at the legacy 0.5 cut, so Experiment 03's matrix stays readable (§3.6).
- TPR at 1% and 10% FPR as a sensitivity strip — reported, never selected from (§3.3).
- Discriminator AUC and per-feature importance, unchanged from spec 03 §6.1, and for third-party rows scoped explicitly to *our delivered motion* (§7).
- `cost` — median wall-clock and CPU-seconds per solve — for the PoW families (§5.2).

### 8.3 Controls

- **Negative control, per family, at the calibrated cut.** Must still flag. §3.5 is explicit that a failure here is a result to publish, not a threshold to widen.
- **Reference population** — the FPR anchor, 5% by construction. Its purpose is to make the other numbers mean something, so it is not itself a finding.
- **Positive control** — `/quiz`, unchanged. If the agent cannot pass a typed arithmetic question the run is broken upstream.
- **The stand-in validity check — new, and the most informative control in this spec.** Run the *reference population itself* against the third-party detectors. It answers a question nobody in this project has been able to ask: does our synthetic stand-in look human to a detector written by someone else?
  - If GoCaptcha and Cap accept the stand-in at roughly their own nominal rates, the stand-in is a defensible proxy and every operating point calibrated against it inherits that support.
  - If they **flag the stand-in**, then our "human baseline" is not human, every cut derived from it is placed against a fiction, and a large part of Experiments 01–03 needs the caveat restated much more strongly. That would be an uncomfortable result and it is the single highest-value number in Experiment 04, because it is the only external check this project has ever had on its own reference.

### 8.4 N, and the cost stated out loud

- **Calibration** is model-free: reference populations and oracle arms run at N ≥ 200 per family, which costs minutes, not model tokens. There is no reason to be stingy with the population that defines the threshold.
- **Owned + Tier A families, oracle and robotic arms**: N ≥ 30 per arm per family, matching Experiment 03 so the two matrices are comparable.
- **Agent cells** stay staged exactly as spec 03 §6.2 set out: screening at N = 10, labelled screening and never quotable as a rate; confirmation at N = 30–50 on the families screening shows to be informative.
- **Tier B**: N in the tens, **hard-capped in code before the run**, with a fresh browser profile per trial (§6.4). Fresh profiles make each trial expensive in wall-clock, and vendor calls are metered, so this is the smallest N in the spec by design and every Tier B row carries its exact executed count.

### 8.5 Falsifier, written before the data

> **If, after recalibration to a common 5% reference FPR, our replicas' TPR is inside the interval of their third-party counterparts on the four families GoCaptcha covers, then Experiment 03's flag rates were not an artefact of weak detectors, reading (b) of §1 is refuted, and Experiment 03's headline stands as measured.**

And the converse, equally committed to in advance: if the replica gap is large and positive for the real implementations, then a substantial part of "PIE passes nine of eleven families" was a statement about our detectors rather than about the families, and the thesis must say so in those words.

### 8.6 Provenance, extended

Everything in spec 03 §6.4, plus:

| Field | Why |
| --- | --- |
| `operating_point_file` + `fpr_target` | a rate is meaningless without the cut that produced it |
| `reference_profile_id` + `synthetic-fixture` flag + reference seed | the FPR is 5% *of that population*, and it is a stand-in |
| `reference_generator` | asserts the reference was not produced by the arm under test (§3.2) |
| `verdict_source` | owned, third-party-local and vendor rows are different kinds of number (§7) |
| `thirdparty_version` (pinned commit / npm version / `unknown` + date) | a library update changes the detector under you |
| `sitekey_id` and `is_test_key` | a test-key row is void, mechanically (§6.2) |
| `browser_profile: 'fresh' \| 'shared'` | a shared profile makes Tier B trials dependent (§6.4) |
| `vendor_authorisation` | Tier B only; a row without it does not enter the ledger (§6.6) |
| `expose_features` | whether the target published its own feature vector during the run (§4.2) |
| `challenge_version` | Experiment 03's own limitation: run records named the detector version but not the challenge, and the challenge is equally part of what was measured |

---

## 9. Failure modes (executable guardrails)

Each maps to an assertion, not to a matter of judgement.

| Failure | Detection | Guard |
| --- | --- | --- |
| Cut calibrated on the arm under test | the reference generator equals the arm's generator | the run record carries `reference_generator`; the calibration script refuses when it matches the arm, and a test asserts the refusal |
| Reference gestures snapped onto their targets | the stand-in's `final_error_px` has near-zero mass | the calibration script asserts the reference landing-error distribution is non-degenerate before emitting a cut; snapping would calibrate `/puzzle` against a robot (§3.2) |
| A decisive fact firing on the reference population | `fpr_floor > 0` in the operating-point file | recorded per rung; a floor above the target emits `cut_at_fpr: null` and flags the family for re-examination, never a softened fact (§3.3) |
| A guessed third-party identifier | a GoCaptcha challenge id or `value` encoding not read from upstream config | Phase 3 reads both from the shipped `gocaptcha.json` and the service; an invented id fails at run time looking like our bug (§5.6) |
| A detector scored at a stale threshold | detector version has no matching operating-point file | hard error at verify time; `REJECT_AT` is deleted so there is no default to silently fall back to (§3.4) |
| A widened threshold hiding a broken detector | negative control unflagged at the calibrated cut | the row is void and the finding is reported; loosening the cut to restore it is forbidden (§3.5) |
| The FPR chosen after seeing the result | a family quoted at 1% while the rest are at 5% | 5% is the single primary; 1% and 10% render as a strip for every family or not at all (§3.3) |
| A test-key row reported as a measurement | `sitekey_id` in the committed dummy-key list | `is_test_key` forces the row to `wiring-only`; the report refuses to render a rate (§6.2) |
| Tier B trials treated as independent | `browser_profile` not `fresh` | the runner refuses a Tier B trial in a reused profile (§6.4) |
| Vendor traffic without authorisation | Tier B run with `vendor_authorisation` empty | the run does not start; the ledger rejects the row (§6.6) |
| A vendor key committed | a key value outside `.env` | gitignored by path, `.env.example` carries names and empty values only (§0) |
| A third-party asset committed | any binary under `services/` | upstream setup fetches into gitignored paths; the review checks the tree (§5.4) |
| A vendor row replayed as if seeded | `reproducible: false` row cited with a seed | `seed: null` is required for vendor instances and the report renders the row as non-replayable (§7) |
| Owned and vendor flag rates pooled | one column mixing `verdict_source` values | `verdict_source` is required per row and the renderer groups on it (§7) |
| GoCaptcha's four modes counted as independent | three of four modes cited as three confirmations | all four declare `detector_family: 'gocaptcha'` and render marked correlated (§5.3) |
| PoW `flagged` reported as a real rate | a PoW family showing a flag column | declared degenerate by the adapter and labelled, with `cost` in its place (§5.2) |
| The server-side move quietly changing a verdict | server and client disagree on replayed telemetry | Phase 2's parity test asserts identical verdicts at the same cut (§4.3) |
| The target handing the agent its feature vector mid-measurement | `expose_features` true in a measured run | the lab and both e2e suites set `PIE_EXPOSE_FEATURES=0`; the run record states which it was (§4.2) |
| Challenge content moved in the same run as the detector | a rung, scene or ladder change inside Experiment 04 | content is frozen at its Experiment 03 state for the whole experiment (§8.1) |
| A non-local target arriving as a default | any hostname in a default, fallback or fixture | `PIE_TARGET_URL` per run, named in the record; nothing hardcoded (§6.5) |

---

## 10. Build order

Strictly sequential; each phase's DoD is green before the next starts. The order puts the confound-resolving work first, so that if the experiment is stopped after Phase 3 it has still answered §1.

### Phase 0 — the interfaces the rest of the spec assumes

Nothing in Phases 1–6 can be built until these exist, and none of them is visible from the outside. Phase 0 is a refactor plus one new arm, and **its DoD is that it moves no number**: `npm run coverage` must reproduce Experiment 03's committed matrix exactly, because nothing about the detection has changed yet.

- [ ] **`score(t: Telemetry)` exported by all eleven detectors**, identical shape (§4.2), replacing four incompatible contracts. `checkbox` returns `max(behaviour, environment)` with both halves in `features`, still never averaged.
- [ ] **`Telemetry` envelope** declared once in `packages/lab/src/adapter.ts`; each family exports a type guard narrowing its own `payload`.
- [ ] `packages/lab/test/challenge-contract.spec.ts` asserts all eleven export `score` and `DETECTOR_VERSION`, and that `score` is **pure** — same input twice, same output, no DOM and no module state. Purity is what lets the page, the server and the calibration script share one implementation.
- [ ] **A `makeTyping` seam** on `PIEDriver`, mirroring the existing `makeGesture`, because `typeInto` currently hardcodes a two-arm branch with no room for a third (§3.2).
- [ ] **The `'stand-in'` arm** added to `ARMS` in `packages/lab/src/control.ts`, overriding both seams with `packages/core/src/capture/synthetic-human.ts` and `packages/core/src/typing/synthetic.ts` (§3.2). It is never an arm under test.
- [ ] The stand-in's landing-error distribution is asserted **non-degenerate** — no endpoint snapping (§3.2's warning), or `/puzzle` is calibrated against a robot.
- [ ] **The runner persists telemetry** to `reports/telemetry/<run_id>.jsonl`, one line per trial, gitignored. Without this Phase 2's parity test has nothing to replay.
- [ ] `npm run check`, `npm run test:e2e` green; `npm run coverage` byte-identical in its verdicts to the committed Experiment 03 matrix.

### Phase 1 — the operating point

- [ ] `scripts/calibrate-detectors.ts` + `npm run calibrate:detectors`; per-family reference populations generated by the **`'stand-in'` arm** of Phase 0 from a committed profile and seed — never by the arm under test.
- [ ] `data/operating-points/<family>.<detector-version>.json` committed for all eleven families; `REJECT_AT` deleted; a missing file is a hard error.
- [ ] Every family's negative control still flags at the calibrated cut — **or its row is declared void and the finding written up** (§3.5).
- [ ] `npm run coverage` re-run in full; the new matrix is reported **beside** Experiment 03's, with the per-family delta and an explicit statement of which families moved and why.
- [ ] `npm run check`, `npm run test:e2e` green.

### Phase 2 — the server-side verdict

- [ ] `POST /api/challenge/verify` in `serve.ts`, lazily importing the family's own detector and its operating point; single-use token per instance.
- [ ] `verdictSource` on the bridge; `PIE_EXPOSE_FEATURES` gating the feature vector, `0` in the lab and both e2e suites.
- [ ] **Parity test**: the `reports/telemetry/*.jsonl` captured by Phase 0 and re-run in Phase 1, replayed through both the in-page scorer and the server scorer, produces identical verdicts at the same cut. This phase ships only when it moves no number (§4.3).
- [ ] Adapters, `control.ts` and the MCP read tools unchanged in behaviour.

### Phase 3 — `services/` and GoCaptcha

- [ ] `services/` created, with its section in `.claude/rules/05-implement.md` and its bullets in `.claude/rules/01-project-config.md` **in the same commit**; ports extended to 4700–4739 in `packages/lab/src/ports.ts`.
- [ ] GoCaptcha vendored and running on `:4720`; assets gitignored; licence preserved.
- [ ] Four apps (`/gc-click`, `/gc-slide`, `/gc-drag`, `/gc-rotate`), four adapters, `detector_family: 'gocaptcha'`, all four rendered marked correlated.
- [ ] Oracle and robotic arms at N ≥ 30 per mode; **the replica gap computed for all four families** — the number §1 exists to produce.

### Phase 4 — Cap, Altcha, and the cost column

- [ ] Cap (`@cap.js/widget` + `@cap.js/server`) and Altcha (`altcha` + `altcha-lib`) both wired into the §4 verify endpoint, neither with a service or a port of its own; all four versions pinned (§5.1).
- [ ] `answered` and `flagged` declared degenerate for pure PoW and labelled; Cap's instrumentation half reported as a real flag rate.
- [ ] `cost` — median wall-clock and CPU-seconds per solve — measured across each library's difficulty settings and rendered as its own column.

### Phase 5 — the matrix, and the check on our own reference

- [ ] `npm run exp02:report` renders TPR@5%FPR with Wilson intervals, the 1%/10% strip, the legacy 0.5 column, `verdict_source` grouping, degenerate and void labels, and the replica gap.
- [ ] **The stand-in validity check** (§8.3) run and reported: the reference population scored by GoCaptcha and Cap. Whatever it says goes in the report in the strongest applicable terms.
- [ ] A full screening pass recorded in `data/runs.db` with the §8.6 provenance populated.

### Phase 6 — Tier B, gated, last, and only on a named authorisation

- [ ] The four apps built and disabled; no keys in the repository; `.env.example` carries names only.
- [ ] The dummy-key list committed; a test-key run renders `wiring-only` and no rate.
- [ ] Fresh-profile-per-trial enforced by the runner; N hard-capped in code.
- [ ] **No vendor run executes until Lukas names the vendor in writing and the authorisation is in the run record.** Wiring-only runs against test keys are the acceptance criterion for this phase; a measured vendor run is a separate decision.

The acceptance criteria for the whole spec are **Phase 1's recalibrated matrix** and **Phase 3's replica gap**. If the matrix cannot show each family's TPR at a stated FPR with its interval, the calibration bought nothing; if the replica gap cannot be computed on at least the four motor families, §1's confound is still live and the thesis still cannot argue reading (a).

### File manifest

What each phase touches, so the blast radius is known before the first edit rather than discovered during it. Paths are relative to `ts/` except where stated.

| Phase | Created | Modified |
| --- | --- | --- |
| 0 | — | all 11 `apps/target-*/src/detector.ts` (add `score`); all 11 `apps/target-*/src/App.tsx` (call it); `packages/lab/src/adapter.ts` (`Telemetry`); `packages/lab/src/control.ts` (`'stand-in'` arm); `packages/lab/src/runner.ts` (persist telemetry); `packages/lab/test/challenge-contract.spec.ts`; `.gitignore` (`reports/telemetry/`) |
| 1 | `scripts/calibrate-detectors.ts`; `../data/operating-points/*.json` ×11 | `package.json` (`calibrate:detectors`); all 11 detectors (delete `REJECT_AT`) |
| 2 | — | `scripts/serve.ts` (`/api/challenge/verify`, `PIE_EXPOSE_FEATURES`); `packages/lab/src/adapter.ts` (`verdictSource`); all 11 `App.tsx` (post telemetry, read the server verdict) |
| 3 | `../services/gocaptcha/`, `../services/README.md`; `apps/target-gc-{click,slide,drag,rotate}/` | `packages/lab/src/ports.ts` (block → 4739); `packages/lab/src/adapter.ts` (+4 adapters); `scripts/serve.ts` (`APPS`); `../.claude/rules/01-project-config.md` and `05-implement.md` (**same commit**); `.gitignore` (service assets) |
| 4 | `apps/target-cap/`, `apps/target-altcha/` | `scripts/serve.ts` (Cap + Altcha verification in the verify endpoint); `package.json` (4 pinned deps) |
| 5 | — | `packages/lab/src/exp02.ts` (matrix columns); `packages/lab/src/report.ts` |
| 6 | `apps/target-{recaptcha2,recaptcha3,hcaptcha,turnstile}/`; `packages/lab/src/thirdparty.ts` (dummy-key list, fresh-profile helper) | `../.env.example` (key **names** only); `scripts/serve.ts` (siteverify proxy); `../py/mcp_config.py` (per-trial CDP endpoint, §6.4) |

### Where each new field lives

Decided here so eleven apps do not each decide differently:

| Field | Type it goes on | File |
| --- | --- | --- |
| `score(t: Telemetry)` | per-family export | each `apps/target-*/src/detector.ts` |
| `Telemetry` | new exported type | `packages/lab/src/adapter.ts` |
| `verdictSource` | `TargetBridge['getState']` return | `packages/lab/src/adapter.ts` |
| `reproducible: boolean` | `ChallengeInstance`, and `seed` widens to `string \| null` | `packages/lab/src/adapter.ts` |
| `detectorFamily?: string` | `TargetAdapter` — absent means the family is its own | `packages/lab/src/adapter.ts` |
| `'stand-in'` | `ARMS` | `packages/lab/src/control.ts` |
| `difficulty`, `challengeVersion` in the cell key | `CellKey` | `packages/lab/src/exp02.ts` |
| dummy sitekey list, `isTestKey()` | new module | `packages/lab/src/thirdparty.ts` |
| operating point loading | verify handler | `scripts/serve.ts` |

Two of these are **breaking changes to shared types** — `ChallengeInstance.seed` widening to nullable, and `evaluate` being replaced by `score` — so every caller is found with `findReferences` before the edit, not with grep (`.claude/rules/05-implement.md`).

---

## 11. Known gaps and expected findings

Stated here because a limitation named by the author is cheap, and the same limitation found by a reviewer is not.

- **Calibrating against a stand-in is still not calibrating against humans.** TPR@5%FPR means 5% of *the synthetic fixture's* traffic. This is a strictly better statistic than a hand-picked 0.5 — it is at least measured, and it is comparable across families — but it is not a human false-positive rate, and no figure may describe it as one. §8.3's validity check is the first external evidence about how wrong the stand-in is; per-family human capture, with consent and the biometric handling of `.claude/rules/13-research-ethics.md`, is the real fix and is not in this spec.
- **The anchor is a small, non-random sample of implementations.** Three open-source libraries and up to four vendor widgets is not "the market". GoCaptcha in particular is one project's opinion about how to detect a slide gesture, and a large replica gap against it is evidence that our detector is weak, not proof that every deployed slider detector is that strong.
- **Escalation and session state are deliberately not built** (§8.1). Deployed CAPTCHAs escalate on failure and score across a session, and ours do not. It is left out because it changes the unit of measurement from trial to session, which would break the comparison against Experiment 03's committed matrix that this whole spec is built on. It is the strongest candidate for spec 05.
- **Challenge content is deliberately frozen** (§8.1). Spec 03 §9's difficulty floor — procedural scenes with clean edges, no motion blur, a small compositional vocabulary — is untouched here and remains true of every perception row.
- **GoCaptcha's four modes are correlated by construction** (§5.3) and can never be four independent confirmations.
- **PoW's `flagged` column is degenerate and the `cost` column is a new kind of number** with no precedent in this project's reporting. It needs its own definition in the thesis and it is not comparable to a rate.
- **Tier B trials share an IP even with fresh profiles** (§6.4). That residual dependence cannot be removed without proxying, and proxying to disguise origin is evasion this repository does not build. It is a stated limitation, not a solved problem.
- **A vendor's detector is a moving target.** It is updated without notice and without a version we can read, so a Tier B row is a measurement of one vendor on one date and the record says exactly that.
- **The expected headline is uncomfortable and should be reported as-is if it holds.** Nine families flagging PIE at 0/30 with no intermediate value anywhere in the column is more consistent with eleven mis-placed thresholds than with nine genuinely indistinguishable families. If Phase 1 turns several of those rows non-zero and Phase 3 shows a large positive replica gap on the motor families, then a substantial part of Experiment 03's headline was a statement about the detectors we wrote rather than about the CAPTCHA families they replicate — and Experiment 03's own conclusions need restating in weaker terms. That would be an unflattering result for the two experiments that preceded it, produced by an instrument built to find exactly this. Publishing it is the point.
