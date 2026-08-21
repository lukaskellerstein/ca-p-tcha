# 02 — Agent Perception & Decision Layer Specification

**Status:** Design
**Schema version:** 1.0
**Depends on:** Experiment 01 (PIE) — the motor layer this experiment sits on top of.
**Target:** Measure whether a competent *local-model* agent can perceive a CAPTCHA, decide what to do, and pass — and, separately, whether its behaviour is flagged. This is the other half of the seam PIE only half-filled.

---

## 0. Scope & Authorization

Experiment 02 is a **measurement instrument, not a solver.** The deliverable is a pair of rates and a feature ranking — *which challenge shapes a local agent solves, whether its behaviour is distinguishable, and which signals give it away* — which is the input to designing stronger CAPTCHAs. A ready-to-run bypass against a named live service is not a research artefact and does not go in this repo or the thesis (`.claude/rules/13-research-ethics.md`).

The rules this section exists to enforce, all inherited from Experiment 01 and the research-ethics protocol:

- **Two outcomes, never one.** Every trial records `solved` (did the agent produce the right answer) *and* `flagged` (was the behaviour distinguishable). Solved *and* flagged means the CAPTCHA worked — a finding, not a failure. Reporting solve rate alone is the mistake this repo exists to avoid.
- **Targets in tiers.** Local replicas you own are pre-approved and are where every run starts. A vendor's own public demo page is an opt-in tier, named by Lukas one at a time, capped in code, provenance logged. A live third-party deployment is out of scope without its operator's written authorisation. Full protocol: `.claude/rules/13-research-ethics.md`.
- **No third-party endpoint is hardcoded.** The target URL comes from config and defaults to `localhost`, exactly as in Experiment 01 (`ts/packages/lab/src/config.ts`). A non-local target is a per-run decision, never a default and never a fallback.
- **The model is local, and its prompts stay on this machine.** The agent is driven through the LiteLLM `local` route (LMStudio), whose config keeps it off any hosted twin (`ai-gateway/litellm/config.yaml`). No model-provider credential enters this repo.
- **Prompts are source, not configuration.** Every prompt lives in a versioned file, so a diff shows what changed between two runs. A prompt edited in place invalidates every earlier number silently.

---

## 1. Engineering Objective

Experiment 01 answered *how the pointer gets there* and left *what to do* to a hardcoded adapter plan. Experiment 02 fills the other half of the seam:

> **Agents perceive and decide; PIE delivers.** The agent reads the challenge and decides *what* — which tile, which target `x`. `@pie/core` decides *how the pointer gets there*.

The research question, answerable by a number:

> **Across challenge shapes, can a competent local-model agent perceive and solve the challenge — and when it does, is its behaviour flagged? Which signals separate it from the human baseline?**

The design has to separate two failure modes that a naive harness pools into one rate:

| Failure mode | Means | Implication for CAPTCHA design |
| --- | --- | --- |
| **Perception failure** | the agent could not read the challenge or decided wrong — `solved = false`, no motion worth judging | the challenge resists *machine perception*; the defence is in the image/task |
| **Motion flag** | the agent decided correctly, but its delivered behaviour was distinguishable — `solved = true`, `flagged = true` | the challenge resists *machine motor output*; the defence is in the behavioural signal |

These are different results with different consequences, and an agent that failed to perceive must never be counted as a robot that got caught moving.

**An agent run is not deterministic.** PIE is reproducible from a seed; an LLM/VLM is not — same prompt, same model, different answer. The design absorbs this the way `.claude/rules/04-experiment.md` requires: a single trial proves nothing, every rate is reported with a Wilson interval, and the model id, version and sampling parameters are recorded in the run because they cannot be seeded.

---

## 2. The repository split — `ts/` and `py/`

Experiment 02 introduces a second language. `deepagents` is Python; the instrument is TypeScript. The tech-stack rules list *"whether Python enters at all"* and *"the agent runtime"* as explicitly undecided forks (`.claude/rules/10-tech-stack.md`), so this section is the decision, made in the open.

The repo splits into two top-level trees, **by ecosystem, along the seam**: the TypeScript tree is the *instrument*, the Python tree is the *agent under test*.

```text
ca-p-tcha/
├── README.md
├── docs/                     specs + thesis — language-neutral, stays at root
├── data/                     profiles (committed) + raw/ (gitignored) — shared
├── reports/                  gitignored run output + committed run records — shared
├── .claude/                  rules, settings — stays at root
├── .mcp.json                 Playwright MCP wiring — shared infra
│
├── ts/                       ALL TypeScript — the measurement instrument
│   ├── package.json          npm workspaces: packages/* + apps/*
│   ├── eslint.config.js      the enforced @pie/core ↔ @pie/lab boundary
│   ├── tsconfig.base.json  biome.jsonc  vitest.config.ts  vitest.e2e.config.ts
│   ├── packages/core/        @pie/core — isomorphic (unchanged)
│   ├── packages/lab/         @pie/lab  — Node only (unchanged)
│   ├── packages/pie-mcp/     @pie/mcp  — NEW: the PIE MCP server (§5)
│   ├── apps/                  challenge targets + capture/explorer (unchanged)
│   └── scripts/              tsx entrypoints (unchanged)
│
└── py/                       ALL Python — the agent under test
    ├── pyproject.toml  uv.lock
    ├── model.py              LiteLLM client: base_url=<litellm>/v1, model="local"
    ├── agents/               deepagents runtime + subagents
    ├── prompts/              versioned prompts, one per challenge shape
    ├── mcp/                  MCP client wiring: Playwright MCP + PIE MCP (§5)
    └── run_experiment.py     the trial-loop orchestrator (§8)
```

What each move preserves, and what it adds:

- **The enforced boundary still holds, and gains a second wall.** `eslint.config.js` continues to forbid a `node:*` import in `@pie/core`, an app importing `@pie/lab`, and `Math.random()` in the libraries. On top of that module boundary, the language split makes the seam a **process boundary**, and the PIE MCP server (§5) makes it a **protocol boundary** — the strongest of the three, because the agent reaches PIE only through MCP tool calls and cannot touch the instrument's memory at all.
- **`data/`, `reports/`, `docs/`, `.claude/` and `.mcp.json` stay at the root**, shared by both trees. Profiles are produced and consumed on the TS side; run records are written on the Python side; both write under `reports/`. Keeping them at the root avoids duplicating the gitignore rules and keeps Experiment 01's committed profiles where they already are.
- **This section describes the *intended* layout.** The physical move is its own change with its own DoD (§10, phase 1); a spec describes what is intended, and the restructure is graded by "the Experiment 01 suite is still green from the new paths".

> The split adds a top-level directory pair, so `.claude/rules/01-project-config.md` gets its `ts/` and `py/` sections in the **same commit** that performs the move — that rule is what keeps the config file worth trusting.

---

## 3. Architecture and the seam

```mermaid
flowchart LR
    subgraph py["py/ — agent under test (Python)"]
        A["deepagents<br/>create_deep_agent"]
        M["LiteLLM route 'local'<br/>→ LMStudio VLM"]
        A <--> M
    end

    subgraph ts["ts/ — instrument (TypeScript)"]
        DS["PIE MCP server (@pie/mcp)<br/>PIEDriver over CDP"]
        T["Target app + its own detector<br/>window.__pie_target"]
        D["Discriminator + feature ranking"]
    end

    B["Chromium on :9334"]

    A -->|"browser_snapshot / screenshot<br/>(PERCEIVE)"| MCP["Playwright MCP"]
    MCP --> B
    A -->|"pie_click / pie_drag (x,y)<br/>(DECIDE what)"| DS
    DS -->|"HOW: path, v(t), sampling"| B
    T -->|"solved? flagged?"| R["Run record"]
    DS -->|"delivery fidelity"| R
    D --> R
```

**One browser, several CDP clients.** A Chromium instance runs with remote debugging on `:9334` (already assumed by `.mcp.json`). Three clients attach to it:

1. **Playwright MCP** — the agent's *eyes*: `browser_navigate`, `browser_snapshot`, `browser_take_screenshot`, `browser_find`. Its *action* tools (`browser_click`, `browser_drag`) serve only as the *robotic delivery arm* (§5), a control rather than the measurement. `browser_evaluate` is deliberately withheld from the agent (§5.3): a raw JS eval could read the verdict.
2. **The PIE MCP server** (`@pie/mcp`, Node) — a second MCP server the agent loads, mirroring only Playwright's *action* tools (§5). It owns its own CDP session and drives `PIEDriver` for *human-like motion*, and injects the Phase 2 recorder to read back delivery fidelity exactly as Experiment 01 does.
3. The **instrument** reads the `window.__pie_target` bridge for the verdict; the agent is given no tool that can (§5.3), so `solved` / `flagged` come from the orchestrator alone.

**The seam, restated as three rules the architecture enforces:**

- The agent emits **decisions**, never motion. The PIE MCP tools (`pie_click`, `pie_drag`, `pie_move`) accept only coordinates and reject a stream of samples-over-time. An agent that could emit its own `v(t)` would make the perception layer and the motor layer inseparable, and the thesis could not say which one moved the number.
- The instrument reads the **verdict and detector score**, not the agent — which is given no tool that can read them (§5.3). Letting the agent self-report `solved` would let a hallucinated "I did it" inflate the solve rate. `solved` and `flagged` both come from `window.__pie_target` read over the instrument's CDP session.
- Nothing flows *back* from the instrument into the agent except a delivery receipt and, through the target, the visible page. A screenshot never crosses into the TS side; a challenge answer never crosses into the instrument. The two halves stay attributable.

---

## 4. The agent (`py/`)

Built on `deepagents.create_deep_agent(...)`, following the course lessons in `ai-agents-course/Version_2/6_langchain-ai/3_deepagents` (`3_mcp` for the MCP wiring, `4_subagents` for context isolation).

### 4.1 Model — local, via LiteLLM

The lessons' `model.py` points `ChatOpenAI` straight at LMStudio (`localhost:1234/v1`). Experiment 02 points it at the **LiteLLM gateway** instead, so the run inherits the gateway's budgets, fallbacks and spend logging:

```python
# py/model.py
from langchain_openai import ChatOpenAI

def get_model(temperature: float = 0) -> ChatOpenAI:
    return ChatOpenAI(
        base_url="http://localhost:4000/v1",   # LiteLLM proxy
        api_key=os.environ["LITELLM_MASTER_KEY"],
        model="local",                          # the ALIAS, never a model name
        temperature=temperature,
        timeout=3600,                           # see the LMStudio timeout note below
    )
```

Two facts from `ai-gateway/litellm/config.yaml` that the run design must respect, or it fails in ways that look like a bad agent rather than a bad setup:

- **Call the alias, never the model name.** `local` routes to the LMStudio VLM and shadow-prices it so budget ceilings can trip; `local-31b`, `uncensored` and `embed` are deliberately *not* fallback targets.
- **Load the model by hand at full context, and raise the client timeout.** A JIT load comes back at 8192 context with a 1 h TTL, making every `max_input_tokens` a lie. Load with `lms load <model> --context-length 262144 --parallel 1 --gpu max`. Prompt processing measures ~100 tok/s on this machine, so an agent-scale prompt needs **minutes** before its first token; LiteLLM's routes carry `timeout: 3600` for exactly this, and the client must match it (`timeout=3600` above) or it gives up first.

### 4.2 Perception and decision

- The agent perceives through Playwright MCP: it navigates to the target, takes a screenshot or accessibility snapshot, and reasons about *what to do*.
- Its output is a **plan of decisions** — "click the tile at (x, y)", "drag the handle to x = 420" — expressed as PIE MCP tool calls (`pie_click`, `pie_drag`) (§5). It never expresses *how* the pointer travels.
- **No hand-tuned kinematics and no per-target hardcoded answer** may live in a prompt. The agent decides from what it perceives; a prompt that encodes "the slider always ends at 100" is a hardcoded answer and defeats the measurement. Failure mode in §9.
- **Subagents** isolate context per challenge shape (the `task` tool). A `perceive` subagent can burn its noisy screenshot tokens in its own window and return only the decision, keeping the orchestrator's context clean — the pattern in lesson `4_subagents`.
- Prompts live in `py/prompts/<shape>.md`, versioned. The `recursion_limit` is capped (the lessons use 50–80) so a confused local model fails fast instead of looping.

### 4.3 Failing loudly

A model call that **refuses, truncates, or times out is its own outcome**, counted and recorded — never silently retried until the model complies. Silent retries turn a measured success rate into a fabricated one (`.claude/rules/05-implement.md`). A refusal is a data point about the agent, not an error to paper over.

---

## 5. The delivery bridge — the PIE MCP server

This is what keeps Experiment 01 alive inside Experiment 02 instead of being bypassed. Playwright MCP's own `browser_click` is an instant dispatch and `browser_drag` is a linear element-to-element drag — which is precisely the **negative control** PIE's detector scores at AUC 1.000. The PIE MCP server exists so the agent can take the *same actions* with human-like motion instead of Playwright's robotic delivery.

### 5.1 PIE MCP — the action tools, delivered human-like

A second MCP server, loaded alongside the Playwright one, that mirrors **only** Playwright's *action* tools — `pie_click`, `pie_drag`, `pie_move`. Where Playwright would dispatch an instant click or a linear drag, PIE renders the same action as a fresh draw from the fitted human profile:

```text
pie_click  {x, y, [hitBox]}                   → { delivery_fidelity }
pie_drag   {from:{x,y}, to:{x,y}, [grabBox]}  → { delivery_fidelity }
pie_move   {to:{x,y}}                          → { delivery_fidelity }
```

- **Written in TypeScript, in a new package `@pie/mcp`** (`ts/packages/pie-mcp/`), because it depends on `PIEDriver` (`@pie/lab`) and `@pie/core`, and all motion code must stay on the TS side of the enforced boundary — the bit-identical kinematics rule, the `Math.random()` ban, the seeded `Rng`. It is Node-only, sits beside `@pie/lab` and imports it, and `eslint.config.js` is extended to cover it. This is the point you raised: the server that references PIE has to be the TypeScript one.
- **It plugs into deepagents the same way Playwright MCP does** — through `MultiServerMCPClient`, launched by command over stdio. `.mcp.json` already runs a Node MCP server this way (`npx @playwright/mcp`), so `@pie/mcp` drops in with the identical mechanism (lesson `3_mcp/main.py`), and the model sees `pie_click` / `pie_drag` as typed tools with no hand-written wrapper to maintain.
- **Each tool closes the loop.** It takes the decision (coordinates), owns a CDP session to the `:9334` browser, injects the Phase 2 recorder, executes the manifest through `PIEDriver`, reads back the `RawTrace`, and returns **delivery fidelity** in the tool result — the same closed-loop check Experiment 01's runner performs (`@pie/lab`, §8.2 of spec 01). Fidelity out of tolerance means the transport distorted the signal, and that trial is measuring the browser, not the detector.

Two things the server deliberately keeps **out of the agent's hands**:

- **The verdict and score.** `@pie/mcp` also exposes `read_verdict` / `read_score`, but the orchestrator (`run_experiment.py`) calls them directly and keeps them **out of the agent's toolset** — otherwise a hallucinated "I did it" inflates the solve rate (§3). deepagents controls which tools reach the model, so the split is only a question of which tool list each caller is given.
- **A raw sample stream.** The action tools accept a decision (coordinates), never a path of samples-over-time. An agent that could hand PIE its own `v(t)` would erase the seam (§9).

### 5.2 Two delivery arms, and why the robotic one is the control

The same decision can be delivered two ways, and which action tools the agent is given (§5.3) decides which — that difference *is* the negative control:

| Arm | The agent calls | Delivery | Role |
| --- | --- | --- | --- |
| `pie` | PIE MCP (`pie_click`, `pie_drag`) | fresh draw from the fitted profile | **the measurement** — is human-like motion flagged? |
| `robotic` | Playwright MCP (`browser_click`, `browser_drag`) | instant click / linear drag | **the negative control** — it *must* be flagged |

The robotic arm is not an alternative to test; it is the load-bearing check from spec 01 §8.5, and here it falls out for free — it is just "use Playwright's own action tools instead of PIE's". If a target's detector does **not** flag the robotic arm, the pipeline is broken and every reassuring number it produced is worthless. Every trial records which arm delivered it (`delivery_arm`), so a robotic-armed trial can never be counted as PIE (§9).

### 5.3 Which tools the agent holds, per arm

The split between the two servers is enforced by the agent's **tool list**, not by the prompt. deepagents decides which tools reach the model — the same lever that withholds the verdict tools in §5.1 — so each trial hands the agent exactly the tools its arm allows, and the wrong server's tools are simply absent.

| Tool | pie-arm | robotic-arm | Why |
| --- | --- | --- | --- |
| `browser_navigate`, `browser_snapshot`, `browser_take_screenshot`, `browser_find` | yes | yes | perception — the agent's eyes, in both arms |
| `pie_click`, `pie_drag`, `pie_move` | yes | — | human-motion delivery: the measurement |
| `browser_click`, `browser_drag` | — | yes | robotic delivery: the negative control |
| `browser_evaluate` | — | — | a raw JS eval can read `window.__pie_target.getState()` and self-report `solved`; never given to the agent |
| `read_verdict`, `read_score` | — | — | orchestrator-only (§5.1) |

Two things this makes mechanical rather than trusted:

- **The agent cannot deliver through the wrong server.** In a pie-arm trial `browser_click` is not in its list; in a robotic-arm trial the `pie_*` tools are not. The arm is decided by what the agent *has*, so a mislabelled trial is impossible, not merely discouraged.
- **The agent cannot read the verdict.** With `browser_evaluate` and `read_verdict` both withheld, the model has no path to `window.__pie_target`. It perceives through screenshots and snapshots — which is all perception needs — and the pass/fail state is the orchestrator's job alone (§8).

---

## 6. Challenge shapes and adapters

### 6.1 The adapter's role shifts

Experiment 01's `TargetAdapter.plan(page)` returned *the gestures that solve the challenge* — hardcoded knowledge of the answer. In Experiment 02 the **agent** produces the plan by perceiving, so the adapter splits into two roles:

- **Judge, always the instrument's job.** `mount`, `readVerdict`, `readScore`, `readFeatures`, `reset` are unchanged and are read by the orchestrator, through the PIE MCP server's withheld verdict tools (§5.1), never by the agent.
- **Perception oracle, the positive control.** The old `plan(page)` is retained as *"the correct plan if perception were perfect"*. Running PIE delivery against the oracle plan measures the ceiling; running it against the agent's plan measures the model. The gap between them is the **perception contribution**, isolated cleanly.

This yields a 2×2 that is the core experimental design:

| | delivery = `pie` | delivery = `robotic` |
| --- | --- | --- |
| **plan = oracle** (perfect perception) | ceiling: is human motion flagged, given a correct answer? | sanity floor: the negative control |
| **plan = agent** (the model) | **the headline measurement**: does the full agent pass, and get flagged? | perception alone, motion deliberately robotic |

### 6.2 Starting shapes and planned ones

- **Now:** `apps/target-slider` (one drag) and `apps/target-tiles` (a click sequence) — both already carry their own detector and the `window.__pie_target` bridge. They are the two shapes Experiment 02 begins with.
- **Planned local replicas**, each a new app with its **own** detector (two targets behind one detector is one target measured twice): a checkbox / risk-scoring style challenge, a text-recognition (type-what-you-see) challenge, an audio challenge. These are named as future shapes, not required by this spec — YAGNI until a run needs them.
- **Vendor-demo tier:** the same adapter interface, pointed at a config-supplied URL that Lukas names for that run under the `.claude/rules/13-research-ethics.md` protocol — one target, capped N, provenance logged, stop at the first sign of harm. No vendor endpoint is written into the repo.

---

## 7. Experiment design (the template every run instantiates)

This section fixes the *metrics and controls*; each concrete run still writes its own six lines (`.claude/rules/04-experiment.md`) in the conversation before it executes, because the metric is chosen before the run, not after.

### 7.1 Metrics

- **Primary — reported as a pair, never one:** `solve_rate` and `flag_rate`, each with a Wilson interval. The pair is the point of the repo; a solve rate alone is the mistake this experiment exists to avoid.
- **Secondary:** discriminator ROC AUC (human vs. agent-driven synthetic) with CV error bars, and the **per-feature importance ranking** — the actionable output that says which signal gives the agent away.
- **Attribution:** every non-solve is labelled `perception_fail` or (for a solve) `motion_flag`, so the two failure modes never pool into one number.

### 7.2 N, controls, falsifier

- **N and why:** a rate needs its Wilson half-width stated up front — 30 trials at 50% is ±18 points and cannot separate 40% from 60%. Agent runs are **expensive**: minutes per prompt on the local VLM, so estimate `tokens × N` before the run and state it out loud if large. A research N is tens.
- **Controls, at minimum:**
  - **Negative control** — the robotic arm (§5.2). Must be flagged (AUC > 0.95), or the run is void.
  - **Perception oracle** — PIE delivery against the adapter's correct plan (§6.1). The ceiling the agent is measured against.
  - **Human baseline** — the profile the delivery was fitted from. Where it is `metadata.source = "synthetic-fixture"`, every figure says so; a stand-in is not a human.
- **Falsifier:** written before the data is seen. Example: *"if the agent solves the slider at ≥ 80% with a flag rate indistinguishable from the human baseline, the hypothesis that this shape resists agents is refuted."*

### 7.3 Provenance recorded per run

Because an LLM cannot be seeded, the run record pins what a seed would otherwise fix:

| Field | Why |
| --- | --- |
| `model` id **and** version (which LMStudio weights behind `local`) | "the same model" changes underneath you; a bare family name is not a version |
| `temperature` / sampling params | the agent is not reproducible from a seed alone |
| PIE delivery `seed`, `profile_id`, `synthetic-fixture` flag | the motor half *is* reproducible, and a stand-in profile is not a human |
| target commit + detector version | the thing being measured moved between runs more often than expected |
| target URL | localhost or the exact vendor page named for that run |
| `N`, trials completed, refusals/timeouts | a crashed or refused trial dropped from the denominator inflates the rate |
| delivery arm per trial | a robotic-armed trial must never be counted as PIE |

---

## 8. Two-outcome record and report

`py/run_experiment.py` is the orchestrator, because in Experiment 02 the *agent* is the thing under test and must drive the loop. Per trial it: resets the target, asks the agent to perceive and decide through the PIE MCP tools, collects the delivery fidelity those tools return, then reads the verdict and score **itself** from `window.__pie_target` (via the withheld `read_verdict` tool, §5.1) — never through the agent. It writes one record per trial:

```json
{
  "index": 0,
  "target": "slider",
  "plan_source": "agent",
  "delivery_arm": "pie",
  "solved": true,
  "flagged": true,
  "perception_ok": true,
  "detector_score": 0.31,
  "delivery_fidelity": { "peak_velocity_rel_error": 0.004, "within_tolerance": true },
  "model": { "route": "local", "weights": "google/gemma-4-26b-a4b", "version": "...", "temperature": 0 },
  "seed": "…",
  "error": null
}
```

- **Report** extends the Experiment 01 renderer with: the 2×2 of §6.1, the perception-vs-motion attribution split, solve/flag rates with Wilson intervals, discriminator AUC, and the feature ranking — human and agent-driven synthetic overlaid on shared axes.
- **A cited number needs a committed run record.** `reports/` is gitignored, so any figure the thesis will use is lifted into a committed run record carrying the provenance table of §7.3 (`.claude/rules/07-results.md`). No number reaches `docs/thesis/` without one.

---

## 9. Failure modes (executable guardrails)

Each maps to an assertion, not a matter of judgement.

| Failure | Detection | Guard |
| --- | --- | --- |
| Agent emits motion, not a decision | a PIE MCP tool receives a sample stream | the tool schema accepts only coordinates (click/drag/move); a stream is rejected |
| Robotic arm not flagged | negative-control AUC ≤ 0.95 | run is void; the detector or pipeline is broken (spec 01 §8.5) |
| Agent self-reports `solved` | `solved` sourced from the agent's text | verdict is read by the instrument from `window.__pie_target`, never from the agent |
| Agent reads the verdict itself | the agent holds a JS-eval or verdict tool | `browser_evaluate`, `read_verdict`, `read_score` are all withheld from the agent's tool list (§5.3) |
| Silent retry on refusal/timeout | a refused call re-rolled without a record | refusal/timeout is counted as its own outcome (§4.3) |
| Robotic trial counted as PIE | `delivery_arm` missing from a record | every trial records its arm; the report groups by it |
| Perception oracle passed off as the agent | `plan_source` missing | every trial records `plan_source`; oracle and agent are never pooled |
| Per-target hardcoded answer in a prompt | a prompt names the answer | prompts are reviewed source; the agent decides from perception (§4.2) |
| Model version drift between runs | `model.version` absent from the record | provenance table §7.3 is mandatory |
| Third-party endpoint hardcoded | a non-localhost default anywhere | target URL is config-only, defaults to localhost, warns otherwise |

---

## 10. Build Order

Strictly sequential; each phase's DoD is green before the next starts.

### Phase 1 — the `ts/` + `py/` split

- [ ] All TypeScript moved under `ts/`; the Experiment 01 suite (`npm run check`, `npm run test:e2e`, `npm run lab`) is green from the new paths.
- [ ] `.claude/rules/01-project-config.md` gains its `ts/` and `py/` sections in the same commit.
- [ ] `eslint.config.js` still enforces the `@pie/core` ↔ `@pie/lab` boundary and the `Math.random()` ban from the new location.

### Phase 2 — the PIE MCP server (`@pie/mcp`)

- [ ] `@pie/mcp` exposes `pie_click` / `pie_drag` / `pie_move`; each drives `PIEDriver` and returns delivery fidelity within Experiment 01 tolerances (peak velocity ≤ 10%, duration ≤ 5%).
- [ ] deepagents loads `@pie/mcp` through `MultiServerMCPClient` alongside Playwright MCP, and a `pie_drag` call round-trips a slider drag.
- [ ] The robotic arm — the agent calling Playwright's own `browser_click` / `browser_drag` — is available for the negative control.
- [ ] The `read_verdict` / `read_score` tools are exposed by the server but withheld from the agent's toolset; the orchestrator reads them (§5.1).

### Phase 3 — the agent loop, perception stubbed

- [ ] deepagents + LiteLLM `local` solves the slider using the **oracle plan** (no perception yet), proving the loop and the model wiring end to end.

### Phase 4 — perception

- [ ] The agent reads a slider screenshot, decides the target `x`, and delivers via PIE. `solve_rate` and its Wilson interval are measured over a stated N.

### Phase 5 — two-outcome record, report, negative control

- [ ] Every trial records `solved` **and** `flagged`, both from the instrument, plus attribution and provenance.
- [ ] The negative control (robotic arm) is flagged; the report renders the 2×2 and the feature ranking.

### Phase 6 — the second shape

- [ ] `target-tiles` runs through the identical harness — three clicks, each delivered and verified separately.

### Phase 7 — the vendor-demo tier (opt-in)

- [ ] A config-supplied URL, named by Lukas for that run, runs under the ethics protocol with N capped in code and provenance logged. Nothing hardcoded.

An agent implementing this should treat the negative control (Phase 5) and the two-outcome record as the acceptance criteria: if the robotic arm is not flagged, or a trial logs a solve without a flag verdict, no amount of the agent "looking like it solved the CAPTCHA" means anything.

---

## 11. Known gaps and expected findings

Stated here because a limitation named by the author is cheap, and the same limitation found by a reviewer is not.

- **The local model may be too weak to perceive reliably.** A 26B VLM may fail to read a distorted-text or tile challenge. That is a **result** — a solve rate near zero with its interval — not a failure of the harness. It says the challenge resists *this* class of agent, which is exactly what the thesis reports.
- **No human-agent baseline.** Experiment 02 measures an automated agent, not a human clicking. The human baseline is the *motion* profile (from Experiment 01), which is a stand-in until a real profile is fitted; every figure says so.
- **Fitts's law is still absent** (inherited from Experiment 01): absolute timing does not scale with distance, so large drags reach unhuman speeds. Shape transfers across scale; absolute timing does not.
- **Coverage is two shapes, then whatever is added.** Findings cover a drag and a click sequence on targets built here. Audio, text-recognition and invisible risk-scoring challenges are named as future shapes, not measured yet.
- **The detectors are ones we wrote.** A detector built to be measured is easier to measure than one built to resist. The vendor-demo tier, under the protocol, is what begins to close that gap.
