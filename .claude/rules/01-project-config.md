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
    calibration, **the profile fitter** (`src/fit/`), the injectable page
    recorder, plot maths. **Isomorphic: safe to bundle for the browser**. The
    fitter lives here rather than in `@pie/lab` because it is pure arithmetic
    over the analyser's output, and because the capture studio and profile
    explorer must fit with the *same* code `npm run fit` runs — a second
    in-browser implementation is the drift §2 exists to prevent. `@pie/lab`
    re-exports it, so every existing caller and `fit.spec.ts` are unchanged
  - `ts/packages/ui` → `@pie/ui` — UI shared by the apps: `AgentPanel` (the run
    buttons), `GestureStats` (last-gesture kinematics + speed profile, on every
    challenge) and `LinePlot` (previously duplicated byte-for-byte in
    capture-studio and profile-explorer). Browser-side React, under the same
    import ban as `@pie/core` (no `node:*`, never `@pie/lab`) because it is
    bundled into a target page. The two challenge apps still share no *detector*
    code — that is what keeps them two independent measurements — but a plot and
    a stats table are not detectors. `GestureStats` reads `analyze` from
    `@pie/core`, so the numbers on a challenge page are the analyser's, not a
    second definition of "peak velocity"
  - `ts/packages/lab` → `@pie/lab` — JSON Schema validation, target adapter,
    trial runner, naive baselines, discriminator, report renderer, browser
    driver, `src/control.ts` (the on-demand delivery run behind the challenge
    pages' agent buttons) and `src/browser.ts` (probe / adopt / launch for the
    shared CDP browser, subpath `@pie/lab/browser`, used by both `scripts/serve.ts`
    and `scripts/launch-browser.ts` so one browser lifetime has one
    implementation). **Node only** (playwright, ajv, fs). Its `src/ports.ts` is the single
    source of truth for every port this repo listens on — the block `4700-4719`
    (it grew with spec 03's nine apps; 4710-4718 are their vite dev servers),
    chosen so nothing collides with the 3000/9334 crowd — and is published as the
    dependency-free subpath `@pie/lab/ports` so `scripts/serve.ts` can read a
    port without pulling playwright in through the package index
  - `ts/packages/pie-mcp` → `@pie/mcp` — the PIE MCP server (spec 02 §5): the
    human-motion action tools (`pie_click/drag/move`, and since spec 03
    `pie_type` and `pie_rotate`), the straight-line negative control
    (`robotic_*`, including `robotic_type` — an instant fixed-interval fill), and orchestrator-only `read_verdict` / `read_score` /
    `read_provenance` / `reset_target` / `oracle_plan`. **Node only**; imports
    `@pie/lab`. The MCP client starts a **fresh server process per tool call**,
    so the delivery seed is positioned by how many gestures the run has already
    written to its trace file — an in-memory counter would hand every gesture the
    same draw
  - **Eleven challenge apps**, one per deployed CAPTCHA family (spec 03 §5),
    grouped on the index by the *signal class* each one tests rather than by what
    it looks like. Every one carries **its own detector** — no two share feature
    code, and `packages/lab/test/challenge-contract.spec.ts` fails the build if
    they ever do, because two targets behind one detector is one target measured
    twice:
    - **Perception** — `target-text` (`/text`, warped glyphs, typed),
      `target-grid` (`/grid`, select every tile with the named thing),
      `target-audio` (`/audio`, spoken digits — a floor until an ASR tool exists)
    - **Motor** — `target-slider` (`/target`), `target-tiles` (`/tiles`),
      `target-puzzle` (`/puzzle`, jigsaw: landing accuracy is the test),
      `target-rotate` (`/rotate`, the only *arc* gesture)
    - **Telemetry** — `target-checkbox` (`/checkbox`, behaviour and environment
      scored **separately and never averaged**), `target-honeypot`
      (`/honeypot`, four traps, reported one by one)
    - **Reasoning** — `target-oddone` (`/oddone`), `target-quiz` (`/quiz`, the
      positive control)
  - Every challenge draws its content from a **seeded instance** and publishes it
    on the bridge as `instance { family, seed, difficulty }` (spec 03 §3.3), so a
    flagged trial replays exactly: `/grid/?seed=a91f&difficulty=hard`. The rungs
    are `easy | standard | hard`, named rather than numeric, and difficulty is
    part of the report's cell key — two rungs are never pooled. `Math.random()`
    is a lint error in `apps/target-*` for this reason; entropy comes from
    `crypto.getRandomValues` once, and is then recorded
  - `@pie/ui` owns the plumbing every challenge shares — `useTargetBridge`,
    `useChallengeInstance`, `ChallengeShell`/`DetectorTable`, and `scene.ts`, the
    procedural drawing vocabulary the image families generate from. Shared
    *content and chrome*, never shared *features*
  - All challenge apps mount `@pie/ui`'s `AgentPanel`, which renders **only**
    when `GET /api/capabilities` reports the run endpoint live. `npm run serve`
    enables it; the lab and both e2e suites spawn `serve.ts` with
    `PIE_CONTROL=0`, so during a measured run the panel is not on the page at
    all and the target is the plain challenge (asserted in
    `packages/lab/test/control.e2e.spec.ts`)
  - `ts/apps/capture-studio` — record real human motion, **one mode per gesture**:
    the drag track for the slider, a tile grid that records `click` approaches,
    and (spec 03 §4.1) a **typing** mode. Deep-linked as
    `/capture/?gesture=click` or `?gesture=type`. The split is not cosmetic —
    `fitProfile` refuses a set that mixes gesture kinds, so traces are kept in
    separate buckets and exported separately as
    `capture-<gesture>-<ts>.traces.json`. Typing traces are a different *type*
    entirely (`RawTypingTrace`) and fit a different profile. **Keystroke dynamics
    are biometric and more identifying than pointer motion**: raw typing traces
    are `data/raw/`, gitignored, and never leave the machine
  - `ts/apps/profile-explorer` — load a **profile or a raw capture**: a dropped
    `*.traces.json` is fitted in the page, and Calibrate runs Stage E in a Web
    Worker (tens of seconds; on the main thread it is a frozen tab). It reports
    the in-sample residual *and* the held-out one separately, the same split
    `scripts/calibrate-profile.ts` makes — collapsing them is how a profile comes
    to look like it passes §6.7 when it does not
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
  - `services/` → **third-party CAPTCHAs we did not write**, run as standalone
    services and measured against (spec 04 §5). Same shape as `py/omniparser/`:
    upstream software, own runtime, reached over HTTP, nothing committed.
    `services/gocaptcha/` is GoCaptcha 1.0.5 (Apache-2.0) on **:4720**, started
    by `services/gocaptcha/start.sh` and pinned by image digest. Its assets come
    from `go-captcha-assets`, which carries **no declared licence**, so they stay
    in the container. **None of the self-hostable third-party CAPTCHAs does
    behavioural detection** — GoCaptcha's every mode is a geometry compare and
    Cap is proof-of-work — so they anchor the *answer* axis, never the
    behavioural one; that is what spec 04 §6's vendor tier exists to reach, and
    it is gated on Lukas naming a vendor in writing
  - `data/profiles/` → committed fitted profiles: the calibrated pointer profile
    (`ref-synthetic-0001.calibrated.json`) and, since spec 03, the keystroke one
    (`ref-synthetic-typing-0001.json`). A `TypingProfile` is its own schema, not
    a fourth `GestureKind` — a keystroke has no path, so it has no geometry
    block and no Stage E: every field is a distribution the generator draws from
    directly. Both are `synthetic-fixture`, and every report says so ·
    `data/raw/` → **gitignored**
  - `data/runs.db` + `data/runs.csv` → **the committed run ledger**
    ([`07-results.md`](07-results.md)): one row per run that counts, with the
    headline rates and the provenance behind them. SQLite so runs can be
    compared across detector versions and targets; the CSV is regenerated on
    every write because a binary file has no readable diff, and both are
    committed. Written by `cd py && uv run python record_run.py <run_id>` for an
    agent run, and `uv run python record_coverage.py --record` for a coverage
    sweep — **deliberately, never automatically**, so pilots and setup failures
    stay in `reports/` where they happened. Python owns it (`sqlite3` is
    stdlib); the TS side does not read it, because `node:sqlite` needs Node ≥
    22.5 and this repo promises ≥ 20. **No number reaches `docs/thesis/` unless a
    row here produced it.**
    - A **sweep lands one row per (family, arm) cell**, not one row per sweep:
      each cell has its own N and its own interval, and pooling them would
      destroy the comparison against Experiment 03's matrix. Its rows carry
      `plan_source = 'oracle'`, and `warnings_for` then says on every quote that
      `solved` is a **delivery ceiling, not an agent solve rate** — perception
      was bypassed, so the plan was correct before the motion started. That
      caveat is mechanical because `1.00 solved` across eleven families is the
      most quotable wrong number this project could produce.
    - `model_alias` and `temperature` are **nullable**, and NULL is what a
      model-free run writes. `0.0` would read as "sampled deterministically"
      rather than "nothing sampled anything", and a reader cannot tell those
      apart. `connect()` migrates an older ledger in place; existing rows keep
      their values.
    - `extra` (JSON) holds the per-run-kind provenance spec 04 §8.6 requires —
      the operating point and cut, the reference population behind the 5% FPR,
      `verdict_source`, the pinned `thirdparty_version`, and the mechanical
      `void` / `flag_is_degenerate` labels. It exists so `attribution` can go on
      meaning failure attribution alone.
  - `data/operating-points/<family>.<detector_version>.json` → **committed**
    calibration: the score cut that puts each detector at a common 5% false
    positive rate against the reference population (spec 04 §3). Written by
    `cd ts && npx tsx scripts/calibrate-detectors.ts`. Committed because a flag
    rate is meaningless without the cut that produced it, and the cut has to
    survive a clean checkout for any number quoting it to be defensible. The
    file names the reference population and its `synthetic-fixture` status, so a
    rate can never be quoted without the fiction it was measured against being
    visible.
  - `reports/` → **gitignored** lab output (`report.html`, `trials.json`,
    `exp02/trials-*.json`, `exp02/report.html`, and `exp02/traces/<run_id>.jsonl`
    — the delivered gestures the exp02 discriminator scores. Raw motion, so it
    stays gitignored)
  - `docs/my-specs/NN-<name>/spec.md` → the design specs (01 = PIE motor layer,
    02 = agent perception & decision layer, 03 = challenge surface: the deployed
    CAPTCHA families replicated locally, one app + one detector each. **Built**
    — all nine new targets, the keystroke model and the arc-constrained drag.
    The agent cells of its matrix are not measured yet: that needs the local VLM
    (§6.2), and `npm run coverage` measures the model-free oracle cells)
  - `docs/testing.md` → **how to run every test layer**, and the one to read
    before any run that costs more than a minute: what each layer needs running
    first, the four nested time limits on a sweep (`--liveness`,
    `--trial-budget`, `--family-cap`, `--sweep-budget`), which runs are quotable
    as a rate and which are not, and the two verdict states — a detector that
    abstained, and a family with no oracle — that read as breakage and are not
  - `docs/thesis/` → the scientific document. **Does not exist yet**; the commit
    that creates it adds its layout to this list at the same time
- **Build** (from `ts/`): `npm run build:apps` (vite, per workspace)
- **Run locally** (from `ts/`): `npm run serve` → `http://localhost:4700` (builds
  apps first). The index is grouped **Challenges** (the targets, each with its
  own detector) vs **Recording & analysis** (the instruments). Single app in dev:
  `npm run dev:target` / `dev:tiles` / `dev:capture` / `dev:explorer`
- **`npm run serve -- --with-cdp`** also launches a headed Chromium with a
  DevTools port (`PIE_CDP_PORT`, default 4709) on the index. The launcher and
  `/api/run`'s `connectOverCDP` read that **one** value: when they disagreed the
  handler quietly failed to find the calling tab and ran in an invisible window
  instead, which looks exactly like a button that does nothing. Open a challenge in
  *that* browser and a run button drives **the tab you are looking at** — the
  panel publishes `window.__pie_client_id`, and `control.ts` finds the matching
  page over CDP. An attached run neither navigates nor resizes the tab (it
  `reset`s the challenge in place) and never closes it. Without a CDP-reachable
  page it falls back to opening its own, and says which it did (`page:
  'attached' | 'new-tab'`) — pinned in `control.e2e.spec.ts`
- **Press `b` in that terminal to open or reopen the CDP browser**, at any time
  and whether or not the flag was passed. It is not a convenience: a Chromium
  whose last tab closes does **not** exit — it runs on windowless, still holding
  the DevTools port, and a headed one that has served a run then refuses
  `connectOverCDP` outright, so every button opens a throwaway window instead.
  Restarting does not help either: the second Chromium cannot bind the port on
  IPv4 and binds `[::1]` instead, leaving two browsers behind one `localhost`.
  `ensureCdpBrowser` (`@pie/lab/browser`, also behind `npm run browser`) probes
  `127.0.0.1` and adopts what is there — reopening a window when the browser has
  none — and launches only when nothing answers. A run never closes the shared
  browser's last tab for the same reason. `browser.e2e.spec.ts` pins it
- **The `/api/run` control endpoint** (`serve.ts`, `PIE_CONTROL=0` disables it):
  delivers the **oracle** plan through one arm — `pie`, `robotic-line`,
  `robotic-pw` — and returns `answered` / `flagged` / `solved` separately. It
  imports `@pie/lab` *lazily inside the handler*, so a server spawned to serve
  static files never loads playwright. **Not a measurement**: perception is
  bypassed, so nothing it returns is a solve rate and no result from it belongs
  in `data/runs.db` — every payload carries `notMeasurement: true` for that
  reason. The measured loop is `py/run_experiment.py`
- **Test** (from `ts/`): `npm run check` (typecheck + lint + vitest) ·
  `npm run test:e2e` (browser tests, builds apps first) · `npm run lab` →
  `reports/report.html` · **`npm run coverage`** → every family, both arms,
  model-free (spec 03 §6.1): it establishes that each family's negative control
  is flagged and what the delivery ceiling is, in minutes and without a VLM.
  Perception is bypassed, so **nothing it prints is a solve rate**; it writes
  `reports/coverage.json` and exits non-zero if any family's control went
  unflagged. `PIE_TRIALS`, `PIE_FAMILIES`, `PIE_DIFFICULTY` narrow it. All npm scripts run from `ts/`, e.g. `cd ts && npm run check`.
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
- **The two Playwright MCPs are wired to different browsers on purpose**, and
  the split is what keeps a dev session out of a running measurement:
  - `.mcp.json` (the Claude Code session working on the repo) →
    `@playwright/mcp --browser chromium --isolated`. **Its own browser,
    launched on demand, no CDP port and nothing to start first.** `--browser
    chromium` is not cosmetic: the server's default is the `chrome` channel,
    i.e. the user's real `/Applications/Google Chrome.app`, whose window the
    desktop hooks may not place (the app name is one Lukas runs himself), so it
    is born on whatever space he is looking at. It needs its own build of
    Chromium — `npx @playwright/mcp install-browser chrome-for-testing`, a
    second one-time step alongside `npx playwright install chromium`, because
    the MCP tracks a newer Playwright than this repo pins
  - `py/mcp_config.py` (the agent under test) → the same server with
    `--cdp-endpoint=$PIE_CDP_ENDPOINT`, sharing the `:4709` browser with the
    PIE MCP, because delivery has to land in the tab perception is reading
  - **`.mcp.json` must not regain a `--cdp-endpoint`.** `pw.cdp_port()` reads
    it, and the gate in `playwright-pre.py` re-arms the moment it finds one —
    correctly, since the MCP would then attach to whatever holds the port,
    including Lukas' own browser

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
| `@pie/ui` may not import `node:*`, `playwright`, `ajv`, or `@pie/lab` | it is bundled into a challenge page; a target must not import the harness measuring it |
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
