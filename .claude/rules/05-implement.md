---
description: "Step 4: Implement — coding rules and this project's layout"
---

# Step 4: Implement

Write clean code from the start. Follow these rules during implementation:

- Do NOT commit via `git` unless explicitly instructed by the user
- When creating diagrams or graphs, use `mermaid`
- Write clean code from the start — don't plan to "clean it up later"
- Refactor continuously — improve code structure immediately when you see issues
- Remove dead code — delete unused functions, variables, imports, and commented code
- Before changing any signature, renaming, or deleting something shared, find
  every caller with `findReferences` where the `LSP` tool is available — grep
  misses the ones spelled differently and finds ones that are not calls.
  [`lsp.md`](lsp.md)
- After writing code: review comments, clean up imports, check for side effects

## Writing anything with a model in the loop

- **Every non-determinism is either seeded or recorded.** `Math.random()` is a
  lint error in `packages/*/src`; a model call cannot be seeded, so its id,
  version and sampling parameters get recorded in the run instead. There is no
  third option where a number just happens.
- **The agent decides *what*; `@pie/core` decides *how*.** Do not let a prompt
  start emitting coordinates over time, and do not let the engine start reading
  the challenge. [`01-project-config.md`](01-project-config.md)
- **A model client is Node-side.** It belongs in `packages/lab` or a new
  `packages/*` on that side of the enforced boundary. A challenge app importing
  one makes the target depend on the thing being measured.
- **Prompts are source, not configuration.** Version them in the repo, in files,
  where a diff shows what changed between two runs. A prompt edited in place
  invalidates every earlier number silently.
- **Fail loudly on a refusal, a truncation or a timeout**, and count it as its
  own outcome. Silently retrying until the model complies turns a measured
  success rate into a fabricated one.

<!-- Below: one section per top-level area of the repo, naming what belongs
     there and what must NOT. Derived from the real directory tree — do not
     invent structure the repo does not have. -->

## `packages/`

The two libraries, and the boundary between them is enforced by
`eslint.config.js` rather than by convention — the table is in
[`01-project-config.md`](01-project-config.md). `@pie/core` is bundled by four
browser apps, so a `node:` import there breaks all of them.

A new library is a new `packages/<name>/` with a `package.json` naming it
`@pie/<name>` and an `exports` map pointing at TypeScript source. These are
internal packages: no build step, no `dist/` to keep in sync. Decide which side
of the boundary it is on *first*, and extend the lint rule to enforce it.

## `apps/`

Vite apps, one per role. Two of them are **challenge targets** carrying a
detector you own (`target-slider`, `target-tiles`); the other two are
instruments (`capture-studio`, `profile-explorer`).

- A new target app is how you test a new *shape* of challenge. It publishes the
  same `window.__pie_target` bridge, because that contract is the entire adapter
  surface, and it gets its own detector rather than sharing one — two targets
  behind one detector is one target measured twice.
- `base: '/<route>/'` and `optimizeDeps.exclude: ['@pie/core']`, then add it to
  the `APPS` table in `scripts/serve.ts` so it is served from the shared origin.
- Apps may not import `@pie/lab`; lint will stop you.

## `scripts/`

`tsx` entrypoints wired to npm scripts. Thin — argument parsing and file I/O.
Logic belongs in `packages/lab`, where it can be tested without a shell.

## `data/` and `reports/`

- `data/profiles/` — committed fitted profiles. Aggregate statistics, which is
  what makes them publishable.
- `data/raw/` — **gitignored**, biometric, never leaves this machine.
- `reports/` — **gitignored** lab output. Anything a thesis will cite has to be
  lifted out into a committed run record; see [`07-results.md`](07-results.md).

[`13-research-ethics.md`](13-research-ethics.md) is the full rule.

## `docs/my-specs/`

Numbered design specifications, one directory each
(`NN-<name>/spec.md`). These describe what is **intended**, and they are the
input to the Plan step, not a record of what exists.

- **Do not edit a spec to match the code.** If the implementation diverged, say
  so in the report and ask — a spec silently rewritten to agree with the code
  stops being able to catch anything.
- Nothing generated belongs here. No captured traces, no profile JSON, no
  plots.

## `docs/thesis/`

The scientific document. **Does not exist yet** — the commit that creates it adds
its layout to [`01-project-config.md`](01-project-config.md) at the same time.

Editing prose here is pre-approved. Writing a *number* here is not, unless a
committed run record produced it — [`07-results.md`](07-results.md).

## Repository root

`README.md`, `package.json` (the workspace globs), `eslint.config.js` (the
enforced boundary), the tsconfig/vitest configs, and the marker files that opt
each linter and formatter in ([`09-code-quality.md`](09-code-quality.md)).

A new top-level directory gets a section here and bullets in
[`01-project-config.md`](01-project-config.md), in the same commit that creates
it. That rule is why this file is worth trusting.

## Repository structure

```text
ca-p-tcha/
├── README.md
├── package.json              npm workspaces: packages/* + apps/*
├── eslint.config.js          the enforced dependency direction
├── packages/
│   ├── core/                 @pie/core — isomorphic, bundled by the apps
│   └── lab/                  @pie/lab  — Node only
├── apps/
│   ├── target-slider/        challenge: one drag       + its detector
│   ├── target-tiles/         challenge: click sequence + its detector
│   ├── capture-studio/       record human drags
│   └── profile-explorer/     inspect a profile live
├── scripts/                  tsx entrypoints for the npm scripts
├── data/
│   ├── profiles/             committed — fitted profiles
│   └── raw/                  GITIGNORED — biometric
├── reports/                  GITIGNORED — lab output
├── docs/
│   ├── my-specs/
│   │   └── 01-parametric-imitation-engine/spec.md
│   └── thesis/               does not exist yet
└── .claude/
    ├── CLAUDE.md
    ├── rules/
    └── settings.json
```
