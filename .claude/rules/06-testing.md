---
description: "Step 5: Testing — define DoD, test, fix and repeat until passing"
---

# Step 5: Testing

**Every code change must be tested before reporting completion. No exceptions.**

> **How to actually run each layer is [`docs/testing.md`](../../docs/testing.md)** —
> every command, what each one needs running first, the four nested time limits
> on a sweep, and how to read a verdict that looks like breakage and is not.
> This file says *what* to verify; that one says *how*. Read it before a run that
> costs more than a minute.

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

**Your Playwright MCP tools do not touch `:4709`.** `.mcp.json` runs the server
`--isolated`, so the first `browser_*` call launches a browser of its own, on
the scratch desktop space, with nothing to start beforehand — no `npm run
browser`, no CDP port. Close it (`browser_close`) when the test is finished.
The shared `:4709` browser belongs to the *agent under test*
(`py/mcp_config.py`); driving it from here would put a dev navigation in a
running trial's tab.

**Starting the `:4709` browser yourself**, when a test genuinely needs it: only
through `.claude/hooks/playwright-launch.sh` (e.g.
`.claude/hooks/playwright-launch.sh npm run browser`) — it lands on the scratch
space, registered as agent-started. Never launch it directly. An instance the
user started is theirs: do not touch it — either launch your own via the
script, or ask the user and only after an explicit yes record the consent.

**The no-touch rule covers every attach path.** A
`chromium.connectOverCDP('http://127.0.0.1:4709')` in your own script is the
act the MCP tools can no longer perform, and nothing watches a script — so
**before any script attaches to `:4709`, run
`python3 .claude/hooks/pw.py owns-port` yourself** (the port comes from
`ts/packages/lab/src/ports.ts`; pass one explicitly to check a different one):
exit 0 means the instance is agent-started, proceed; exit 1 means it is the
user's — ask first.
Driving the user's browser from a script raises *their* window on *their*
workspace and steals their keyboard focus mid-work (measured here 2026-08-23).

**A headed browser your own script launches goes through the launch script
too** — `.claude/hooks/playwright-launch.sh npx tsx <script>` — so its window
is born on the scratch space like every other agent browser. Never launch a
headed browser bare: macOS creates new windows on whatever space the user is
looking at (a `newPage()` against `:4709` is how one landed in the middle of
the user's screen, 2026-08-23). A headless browser needs no placement — run
that script directly.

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
