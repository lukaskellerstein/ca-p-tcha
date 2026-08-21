---
description: Project configuration — research question, architecture, paths, dev environment
---

# Project Config

<!-- Filled from what the repo actually contains. Every line must be verifiable
     by reading a file in the repo — never write an aspiration here. Delete any
     bullet that does not apply rather than leaving a placeholder.
     Machine paths are written `~/Projects/...`, never `/Users/<name>/...`: the
     username is wrong on every other machine and wrong here too if it was
     guessed. A path outside this repo is verified with `ls` before it is
     written — including its capitalisation, which macOS forgives and Linux
     does not. -->

- **Project**: ca-p-tcha — a research platform for measuring whether current
  CAPTCHAs still separate humans from AI agents, and the thesis reporting that
  measurement. Agents attempt challenges; each challenge's own detector and an
  offline discriminator judge the attempt; the report names **which features gave
  the agent away**. Those findings are the input to designing stronger CAPTCHAs,
  which is the point of the exercise (`README.md`, `docs/thesis/`)
- **PIE (experiment 01) is the motor layer, not the whole project.** It captures
  the statistical signature of a human pointer gesture, fits a model, and
  synthesises fresh gestures matching the source distribution. Agents call it to
  render a decision into pointer motion (`docs/my-specs/01-parametric-imitation-engine/spec.md`)
- **Repo**: `~/Projects/Github/lukaskellerstein/ca-p-tcha`, default branch `main`,
  remote `github.com/lukaskellerstein/ca-p-tcha`
- **Architecture**: a root split (spec 02 §2) — `ts/` holds all TypeScript (the
  measurement instrument), `py/` holds all Python (the Experiment 02 agent under
  test). **`ts/` is itself the npm-workspaces root**: `package.json`,
  `eslint.config.js`, `biome.jsonc`, `tsconfig*` and `vitest*` all live in `ts/`,
  with `ts/packages/*` + `ts/apps/*` the workspaces. So **npm commands run from
  `ts/`** — `cd ts && npm run check`. Only `.markdownlint-cli2.yaml` and
  `.mcp.json` stay at the repo root, next to `data/`, `reports/`, `docs/` and
  `py/`. Three libraries and four vite apps; the `@pie/core` ↔ `@pie/lab` split is
  a hard boundary, not a convention (see below)
- **Structure**:
  - `ts/packages/core` → `@pie/core` — analyser, seeded PRNG, generative engine,
    calibration, the injectable page recorder, plot maths. **Isomorphic: safe to
    bundle for the browser**
  - `ts/packages/lab` → `@pie/lab` — profile fitting + JSON Schema, target adapter,
    trial runner, naive baselines, discriminator, report renderer, browser
    driver. **Node only** (playwright, ajv, fs). Its `src/ports.ts` is the single
    source of truth for every port this repo listens on — the block `4700-4709`,
    chosen so nothing collides with the 3000/9334 crowd — and is published as the
    dependency-free subpath `@pie/lab/ports` so `scripts/serve.ts` can read a
    port without pulling playwright in through the package index
  - `ts/packages/pie-mcp` → `@pie/mcp` — the PIE MCP server (spec 02 §5): the
    human-motion action tools (`pie_*`), the straight-line negative control
    (`robotic_*`), and orchestrator-only `read_verdict` / `read_score` /
    `read_provenance` / `reset_target` / `oracle_plan`. **Node only**; imports
    `@pie/lab`. The MCP client starts a **fresh server process per tool call**,
    so the delivery seed is positioned by how many gestures the run has already
    written to its trace file — an in-memory counter would hand every gesture the
    same draw
  - `ts/apps/target-slider` — one-drag challenge, plus the detector you own
  - `ts/apps/target-tiles` — click-a-sequence-of-tiles challenge, with its own
    detector that shares no code with the slider's, on purpose
  - `ts/apps/capture-studio` — record real human drags, export them for fitting
  - `ts/apps/profile-explorer` — load a profile, generate live, watch residuals
  - `ts/scripts/` — `tsx` entrypoints for the npm scripts, incl. `launch-browser.ts`
    (the shared CDP browser on `:4709` both MCP servers attach to, spec 02 §3;
    `PIE_WINDOW=1280,900` when a challenge does not fit the default window),
    `exp02-smoke.ts` (the model-free pre-flight, `npm run exp02:smoke`) and
    `report-exp02.ts` (`npm run exp02:report`)
  - `py/` → the Experiment 02 agent (uv, Python 3.12): deepagents + Playwright MCP
    (perception) + `@pie/mcp` (action) + OmniParser visual grounding
    (`perception.py`), driven by a local model via LiteLLM. `run_experiment.py` is
    the two-outcome orchestrator, `provenance.py` records what a seed cannot fix
    (spec 02 §7.3), and `agent.py` can delegate perception to a `perceive`
    subagent (§4.2, `PIE_SUBAGENT=1` — off by default, it costs wall-clock).
    **Node/TS never imports it** — it is the thing being
    measured. `.env` is gitignored; `.env.example` is the template. Tests:
    `cd py && uv run pytest` (pytest is a `dev` dependency group)
  - `py/omniparser/` → a vendored standalone FastAPI **service** wrapping Microsoft
    OmniParser v2 (the agent's visual grounding — screenshot in, numbered element
    boxes out, on `:8500`). Its own heavy `uv` env (torch etc.), separate from the
    agent's. `weights/` (~1GB) and its `.venv/` are gitignored; the agent reaches
    it over HTTP, like LiteLLM. Run: `cd py/omniparser && uv sync && uv run server.py`
  - `data/profiles/` → committed fitted profiles · `data/raw/` → **gitignored**
  - `data/runs.db` + `data/runs.csv` → **the committed run ledger**
    ([`07-results.md`](07-results.md)): one row per run that counts, with the
    headline rates and the provenance behind them. SQLite so runs can be
    compared across detector versions and targets; the CSV is regenerated on
    every write because a binary file has no readable diff, and both are
    committed. Written by `cd py && uv run python record_run.py <run_id>` —
    **deliberately, never automatically**, so pilots and setup failures stay in
    `reports/` where they happened. Python owns it (`sqlite3` is stdlib); the TS
    side does not read it, because `node:sqlite` needs Node ≥ 22.5 and this repo
    promises ≥ 20. **No number reaches `docs/thesis/` unless a row here produced
    it.**
  - `reports/` → **gitignored** lab output (`report.html`, `trials.json`,
    `exp02/trials-*.json`, `exp02/report.html`, and `exp02/traces/<run_id>.jsonl`
    — the delivered gestures the exp02 discriminator scores. Raw motion, so it
    stays gitignored)
  - `docs/my-specs/NN-<name>/spec.md` → the design specs (01 = PIE motor layer,
    02 = agent perception & decision layer)
  - `docs/thesis/` → the scientific document. **Does not exist yet**; the commit
    that creates it adds its layout to this list at the same time
- **Build** (from `ts/`): `npm run build:apps` (vite, per workspace)
- **Run locally** (from `ts/`): `npm run serve` → `http://localhost:4700` (builds
  apps first). Single app in dev: `npm run dev:target` / `dev:capture` / `dev:explorer`
- **Test** (from `ts/`): `npm run check` (typecheck + lint + vitest) ·
  `npm run test:e2e` (browser tests, builds apps first) · `npm run lab` →
  `reports/report.html`. All npm scripts run from `ts/`, e.g. `cd ts && npm run check`.
  Python: `cd py && uv run pytest`
- **Experiment 02** (from `ts/`): `npm run browser` (the shared CDP browser) ·
  `npm run exp02:smoke` (model-free pre-flight: drives the whole action path from
  the oracle plan, so a broken tool call is found in seconds instead of by paying
  a VLM for it) · `npm run exp02:report` → `reports/exp02/report.html`. The trial
  loop itself is `cd py && uv run python run_experiment.py`
- **Key dependencies**: typescript 5.7, react 18, vite 6, vitest 2, playwright,
  ajv + ajv-formats, tsx; eslint 9 + typescript-eslint 8
- **Package manager**: npm (`package-lock.json`, workspaces). Node >= 20.
  `npx playwright install chromium` is a required one-time step

## Agents perceive and decide; PIE delivers

The seam that keeps the two halves of the research separable:

| Layer | Owns | Must not |
|:--|:--|:--|
| Agent (LLM/VLM, computer-use, or scripted) | reading the challenge and deciding *what* — which tile, which target `x`, when to give up | carry hand-tuned kinematics, or a per-target hard-coded answer |
| `@pie/core` engine | deciding *how the pointer gets there* — path, velocity profile, sampling, quantisation | know which challenge it is solving, or read a screenshot |
| Target adapter (`@pie/lab`) | the `window.__pie_target` bridge each challenge app publishes | assume a challenge is one drag on a `#handle` — `apps/target-tiles` exists to catch exactly that |

Why it is enforced rather than suggested: a perception improvement and a motor
improvement must be attributable separately, or the thesis cannot say which one
moved the number. It also keeps motor-model work measurable without paying for a
model run.

## Every trial has two outcomes

Record both, always. `solved` alone is not a result:

| Outcome | Source | Means |
|:--|:--|:--|
| `solved` | the challenge app | the agent produced the right answer |
| `flagged` | the target's own detector, and the offline discriminator's AUC | the behaviour was distinguishable |

Solved **and** flagged means the CAPTCHA worked — a finding, not a failure. An
AUC of 0.5 means indistinguishable *to that feature set*, which is not the same
thing as "human".

## The dependency direction is enforced, not documented

`eslint.config.js` makes these errors, not review comments. Read it before
moving code between the two packages:

| Rule | Why |
|:--|:--|
| `@pie/core` may not import `node:*`, `playwright`, `ajv` | the apps bundle it; a node import breaks all four |
| `@pie/core` may not import `@pie/lab` | wrong direction |
| `apps/*` may not import `@pie/lab` | it is Node-only |
| `Math.random()` banned in `packages/*/src` | spec §7 — every draw comes from a seeded `Rng`, or reproducibility is unsatisfiable and seed reuse is invisible |

An agent runtime gets no exemption. A model client is Node-side and belongs in
`packages/lab` or a new `packages/*` on that side of the line; a challenge app
must never import one, or the target starts depending on the thing being
measured.

## Scope and data handling

Both are the repo's own rules (`README.md` § Scope, spec § 0, `.gitignore`), and
they are what makes this a research instrument rather than something else. The
full protocol — permitted targets, vendor demo pages, biometric handling,
disclosure — is [`13-research-ethics.md`](13-research-ethics.md). The two facts
you need before touching any config:

- **The lab's target URL comes from config and defaults to `localhost`.** No
  third-party endpoint is hardcoded anywhere in this repo, and none should be
  added. A non-local target is a per-run decision Lukas makes explicitly, never a
  default and never a fallback.
- **Captured human motion is biometric data.** Raw traces stay in `data/raw/`,
  which is gitignored and never leaves the machine that captured them. Only
  fitted profiles are committed, to `data/profiles/`.
