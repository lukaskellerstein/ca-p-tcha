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
- **Architecture**: npm workspaces monorepo — `packages/*` + `apps/*`
  (`package.json` `workspaces`). Two libraries and four vite apps; the split
  between them is a hard boundary, not a convention (see below)
- **Structure**:
  - `packages/core` → `@pie/core` — analyser, seeded PRNG, generative engine,
    calibration, the injectable page recorder, plot maths. **Isomorphic: safe to
    bundle for the browser**
  - `packages/lab` → `@pie/lab` — profile fitting + JSON Schema, target adapter,
    trial runner, naive baselines, discriminator, report renderer, browser
    driver. **Node only** (playwright, ajv, fs)
  - `apps/target-slider` — one-drag challenge, plus the detector you own
  - `apps/target-tiles` — click-a-sequence-of-tiles challenge, with its own
    detector that shares no code with the slider's, on purpose
  - `apps/capture-studio` — record real human drags, export them for fitting
  - `apps/profile-explorer` — load a profile, generate live, watch residuals
  - `scripts/` — `tsx` entrypoints for the npm scripts
  - `data/profiles/` → committed fitted profiles · `data/raw/` → **gitignored**
  - `reports/` → **gitignored** lab output (`report.html`, `trials.json`)
  - `docs/my-specs/NN-<name>/spec.md` → the design specs
  - `docs/thesis/` → the scientific document. **Does not exist yet**; the commit
    that creates it adds its layout to this list at the same time
- **Build**: `npm run build:apps` (vite, per workspace)
- **Run locally**: `npm run serve` → `http://localhost:3000` (builds apps first).
  Single app in dev: `npm run dev:target` / `dev:capture` / `dev:explorer`
- **Test**: `npm run check` (typecheck + lint + vitest) · `npm run test:e2e`
  (browser tests, builds apps first) · `npm run lab` → `reports/report.html`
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
