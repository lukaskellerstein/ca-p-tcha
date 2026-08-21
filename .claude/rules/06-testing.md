---
description: "Step 5: Testing — define DoD, test, fix and repeat until passing"
---

# Step 5: Testing

**Every code change must be tested before reporting completion. No exceptions.**

## 5a. Define your Definition of Done

Before testing, **write out your DoD checklist in the conversation** so the user
can see what you intend to verify. Example:

> **Definition of Done for this task:**
>
> - [ ] `npm run check` green — typecheck, lint, unit tests
> - [ ] `generate` returns `{x, y, t}` samples for the given profile
> - [ ] Two runs with different seeds produce different paths
> - [ ] Velocity over the path is non-constant
> - [ ] Coordinates are sub-pixel, not integer-snapped
> - [ ] `nvim-tools --json --all` adds no findings against the baseline

## 5b. Run the project's own suite first

```bash
npm run check        # typecheck + lint + unit tests
npm run test:e2e     # browser tests; builds the apps first
npm run lab          # full trial run -> reports/report.html
```

`npm run lab` needs a served target (`npm run serve`) and
`npx playwright install chromium` once.

## 5c. Test what the change actually produces

**Library / algorithm changes** — run the code and look at the numbers. This
repo's output is a *distribution*, so "it returned an array" is not a test. The
checks that actually catch a broken generator, from
`docs/my-specs/01-parametric-imitation-engine/spec.md` § 3:

| Assert | Broken if |
|:--|:--|
| path shape | the points are collinear — a straight line means the Bezier stage is inert |
| velocity `v(t)` | constant — the velocity mapping is not being applied |
| determinism | two runs with the same seed differ, or two runs with different seeds are identical — the PRNG is not seeded |
| precision | coordinates are all integers — sub-pixel math was rounded away |
| round trip | a generated population re-analysed does not land on the profile it was generated from |

**Agent / trial changes** — the output is a *rate*, so one run is not a test:

| Assert | Broken if |
|:--|:--|
| both outcomes recorded | a trial logs `solved` without `flagged`, or vice versa — half a result |
| N and interval | a rate is reported without its Wilson interval, or N is too small to separate the arms |
| negative control | the naive baseline (`packages/lab/src/baselines.ts`) is **not** flagged — if the pipeline cannot catch a straight line at constant speed, none of its other numbers mean anything |
| provenance | seed, profile id, model id + version, target URL and trial count are not in the run record |
| failure attribution | perception failures and motion flags are pooled into one number |
| no silent retries | a refused, truncated or timed-out model call quietly re-rolled instead of being counted |

Run each of these as an actual assertion, not by eye over printed output. Where a
plot is the clearest evidence, write it to `reports/` and say where it is.

**Every code change** — repo-wide lint / format / type check:

```bash
nvim-tools --json --all
```

Your change must not add findings, measured against the baseline you took in the
Understand step. How to read the output (including `gated-off`), and why this
never replaces the project's own suite: [`machine-tools.md`](machine-tools.md).

**Non-testable changes** (docs, config only): explicitly state why no runtime
test is needed.

## 5d. Fix and repeat

If a test fails: fix the issue, then retest. Repeat until all DoD items pass. If
you hit a problem you repeatedly cannot resolve, ask the user for help rather
than reporting partial success.

**Fixing a test by loosening its threshold is not fixing it.** Widening a
tolerance until a run passes deletes the only thing that would have caught the
regression. If a bound is genuinely wrong, say so explicitly and justify the new
one with a measurement.

## 5e. Never report completion without testing

If you write code and stop without verifying it works, you have failed. Testing
is YOUR responsibility — the user should never need to ask you to test.
