---
description: "Reference: Technology stack — TypeScript throughout, read from the manifests"
---

# Reference: Technology Stack

<!-- Read from manifests (package.json, pyproject.toml, go.mod, Chart.yaml),
     never guessed. Pin the versions that actually constrain choices; omit the
     ones that do not. Delete sections that do not apply. -->

**TypeScript everywhere, one language on purpose.** Capture runs in the page,
analysis runs in Node, and the two must use *bit-identical* kinematics code —
`@pie/core` is the same module in both. Splitting capture and validation across
languages guarantees the implementations drift and the round-trip test silently
passes against the wrong baseline (spec § 2). That reasoning is why a second
language needs a real argument, not a preference.

## What the manifests pin

| Concern | Choice | Where |
|:--|:--|:--|
| Language | TypeScript 5.7, ES2022, `strict: true` | root `package.json`, `tsconfig.base.json` |
| Runtime | Node ≥ 20 | `engines` |
| Package manager | npm workspaces — `packages/*`, `apps/*` | `package-lock.json` |
| UI | React 18.3 + Vite 6 | `apps/*/package.json` |
| Test runner | Vitest 2.1 (unit + a separate e2e config) | `vitest.config.ts`, `vitest.e2e.config.ts` |
| Browser automation | Playwright 1.49, Chromium | `@pie/lab` |
| Profile validation | ajv 8 + ajv-formats 3 | `@pie/lab` |
| Script runner | tsx 4.19 | root `devDependencies` |
| PRNG | PCG32, implemented in-repo | `packages/core/src/engine/prng.ts` |
| Plotting | static HTML + inline SVG, no chart library | `packages/core/src/plot/` |

Internal packages export TypeScript source directly — no build step, no `dist/`.

## eslint is here, and it is not the machine's linter

`09-code-quality.md` says prettier and eslint are not installed on this machine
and must not become repo scripts. This repo carries **eslint 9 +
typescript-eslint 8 anyway**, as a local devDependency behind `npm run lint`, for
one reason: it enforces the dependency direction between `@pie/core` and
`@pie/lab` (`eslint.config.js`), and the ban on `Math.random()`. Biome cannot
express those rules, and they are the constraints most likely to be violated
silently.

So the split is: **biome formats and lints style** (editor and `nvim-tools`);
**eslint enforces architecture** (`npm run check`). Do not add prettier, do not
move formatting into eslint, and do not add lint rules to eslint that biome
already covers.

## Scripting & Automation

- Default: whichever language the component is written in, not a fifth one
- Shell scripts only for trivial one-liners

## Conventions this machine imposes

- **One formatter per filetype.** Biome owns the JS/TS family; prettier is not
  installed. Python, if it ever arrives, formats with the ruff CLI chain.
- Tools run only where the repo carries their config file — see
  [`09-code-quality.md`](09-code-quality.md), which lists the markers this repo
  actually has. `.markdownlint-cli2.yaml` means the thesis is linted too.

## Not yet decided

Left open on purpose — each is a real fork, and picking one silently in an
implementation step is how a repo ends up with two:

- **The agent runtime.** Which provider SDK, and whether LLM/VLM agents run
  through one adapter interface alongside the scripted agent, or as their own
  package. Whatever it is, it is Node-side and it is not importable by an app —
  [`01-project-config.md`](01-project-config.md)
- **Whether Python enters at all**, for statistics and thesis figures. It buys
  better plotting and worse guarantees: any kinematics that crosses the language
  boundary re-opens the drift problem above. If it comes in, it consumes
  committed JSON and produces figures — it does not re-implement the analyser
- **Thesis format** — markdown in `docs/thesis/` (markdownlint already covers it)
  versus LaTeX, and how figures get regenerated
- **Run-record ledger format** — what a committed measurement looks like on disk
  ([`07-results.md`](07-results.md))
