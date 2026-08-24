# WORKFLOW — MANDATORY FOR ANY PROMPT THAT RESULTS IN CHANGES

**If you are going to use the Edit or Write tool, you MUST
complete the workflow in `rules/` before reporting completion.** Applies to every
type of work — library code, agent harnesses, specs, thesis prose, docs, config,
scripts. No exceptions.

Steps, in order (each phase's detailed procedure is in the correspondingly-numbered
`rules/` file — already loaded into context, no need to open it):

1. **Understand** → [`rules/02-understand.md`](rules/02-understand.md)
2. **Plan** → [`rules/03-plan.md`](rules/03-plan.md) *(skip for trivial changes)*
3. **Design the experiment** → [`rules/04-experiment.md`](rules/04-experiment.md)
   *(only when the change produces or changes a measurement)*
4. **Implement** → [`rules/05-implement.md`](rules/05-implement.md)
5. **Test** → [`rules/06-testing.md`](rules/06-testing.md)
6. **Record the result** → [`rules/07-results.md`](rules/07-results.md)
   *(only when the change produces or changes a measurement)*
7. **Report** → [`rules/08-report.md`](rules/08-report.md)

Steps 3 and 6 are the research half, and they are conditional on purpose. A typo
fix skips them. Anything that produces a number the thesis could cite does not —
a metric chosen after seeing the result is not a measurement, and a number
without a run behind it cannot be defended by anyone, including you.

Reference files: [`rules/01-project-config.md`](rules/01-project-config.md)
(paths, layout, what exists and what does not yet),
[`rules/09-code-quality.md`](rules/09-code-quality.md),
[`rules/10-tech-stack.md`](rules/10-tech-stack.md),
[`rules/11-communication.md`](rules/11-communication.md),
[`rules/12-security.md`](rules/12-security.md),
[`rules/13-research-ethics.md`](rules/13-research-ethics.md) (targets, biometric
data, disclosure — read it before pointing anything at a hostname),
[`rules/machine-tools.md`](rules/machine-tools.md) (the `nvim-tools` and
`lukas-ps` CLIs — pre-approved, read-only),
[`rules/lsp.md`](rules/lsp.md) (the `LSP` tool — only in repos that opted in,
and deferred, so it must be loaded before it can be called).

**NEVER report completion without first running the code and showing the
numbers.** This repo's output is a probability distribution and an agent success
rate, so a function that returns an array of the right shape is not evidence that
it works — assert on the statistics, or plot it and say where the plot is.
Verification is YOUR responsibility — the user should never need to ask you to test.

**Trivial changes** (a typo, a comment, a README line): skip steps 2, 3 and 6.
State what you'll do and proceed.

## ca-p-tcha at a glance

- **The research question is whether current CAPTCHAs still separate humans from
  AI agents.** Not whether one *can* be beaten — that answer is known and
  uninteresting — but **which** signals still carry information against a
  competent agent, and how much. The thesis reports that measurement and argues
  from it toward what the next generation of CAPTCHAs should measure instead.
  This is a measurement instrument for building stronger defences; the
  deliverable is a published result, never a working bypass.
- **Agents perceive and decide; PIE delivers.** The agent under test — LLM/VLM,
  computer-use, or scripted — reads the challenge and decides *what* to do (which
  tile, which target `x`). `@pie/core` decides *how the pointer gets there*. That
  seam is load-bearing: a perception change must not touch the motor model, and a
  motor change must be measurable without re-running a model.
- **A trial has two outcomes, not one.** Did the agent **solve** the challenge,
  and did the detector **flag** it. Reporting solve rate alone is the mistake
  this repo exists to avoid — 100% solved while 100% flagged means the CAPTCHA
  is working, and is a *result*, not a failure.
- **The output is a statistical model, not a recording.** Generated motion is a
  fresh draw from a fitted distribution of velocity / acceleration / jerk /
  curvature. A path that replays a captured sequence is a failed output.
- **The repo has real code now**, and the working tree is mid-restructure into an
  npm-workspaces monorepo — `git ls-files` still lags what is on disk, so read
  both. PIE (experiment 01) is complete and measured; `README.md` § Current
  results has the numbers, including the ones that are unflattering.
- **Two challenge targets are committed**, deliberately different shapes:
  `apps/target-slider` (one drag) and `apps/target-tiles` (a click sequence).
  The second exists to catch assumptions the harness baked in from the first.
- **Specs are designs, the thesis is the deliverable.** `docs/my-specs/NN-<name>/spec.md`
  describes what is *intended*; `docs/thesis/` holds the scientific document.
  Neither is a place to record generated output.
- **Linting and formatting are wired** — the marker files at the repo root are
  live, so `nvim-tools --json --all` covers TypeScript and markdown alike,
  including the thesis. [`rules/09-code-quality.md`](rules/09-code-quality.md)
  has the table.
- **Two Playwright MCPs, deliberately not the same one.** `.mcp.json` — the
  session you are reading this in — runs `@playwright/mcp --browser chromium
  --isolated`: **its own browser, no CDP port, nothing to start first.**
  `py/mcp_config.py` — the *agent under test* — runs the same server with
  `--cdp-endpoint` against the shared browser on `:4709`, because the PIE MCP
  has to deliver motion into the very tab the agent is perceiving. Keeping them
  apart is not tidiness: a dev navigation into the shared browser lands in a
  running trial's tab, and that contaminates a measurement. **Do not add
  `--cdp-endpoint` to `.mcp.json`** — the ownership gate in `playwright-pre.py`
  re-arms if you do, and every `browser_*` call starts getting denied whenever
  Lukas has a browser of his own on the port.
- **The desktop hooks keep agent browsers out of sight.** `.claude/hooks/`
  (`pw.py`, `playwright-{pre,post,cleanup}.py`, `playwright-launch.sh`) parks
  them on the space labelled `playwright`. Placement is armed for the length of
  one tool call and torn down again — never a persistent yabai rule — because
  the MCP's browser and Lukas' own `npm run browser` are the same build under
  the same app name, and a rule cannot tell them apart at window creation. If
  the armed seconds still capture a window of Lukas' (his serve browser starting
  at the wrong moment), the post hook gives it back to his home space —
  a browser of his must never sit on the scratch space.
  Three hard rules:
  **start the `:4709` browser only through `.claude/hooks/playwright-launch.sh`**
  (e.g. `.claude/hooks/playwright-launch.sh npm run browser`) — never directly;
  **a `:4709` instance the user started is theirs, whatever the attach path** —
  a `connectOverCDP` in your own script needs
  `python3 .claude/hooks/pw.py owns-port` to exit 0 first, and a headed browser
  a script launches itself starts through the launch script
  ([`rules/06-testing.md`](rules/06-testing.md) § the shared CDP browser); and
  **no hook may ever change the user's active space** — `pw.py` says why, and
  that is a hard rule, not a preference.

Full facts → [`rules/01-project-config.md`](rules/01-project-config.md); stack and
conventions → [`rules/10-tech-stack.md`](rules/10-tech-stack.md); what may be
targeted → [`rules/13-research-ethics.md`](rules/13-research-ethics.md).

## Standing authorizations — do NOT ask before doing these

These actions are pre-approved. Run them yourself when the situation calls for it.

### Read-only inspection (always safe)

- `git status`, `git diff`, `git log`, `git show`, `git ls-files` — in this repo
- Reading any tracked file, and anything under `docs/`
- `ls`, `find`, `rg` / `grep` inside `~/Projects/Github/lukaskellerstein/ca-p-tcha`
- Running this repo's own test suite, its generator scripts and its lab
  **against local targets** — from `ts/` (the workspace root): `cd ts &&
  npm run check`, `npm run test:e2e`, `npm run lab`, `npm run bootstrap`

This machine's own `nvim-tools` and `lukas-ps` are pre-approved too, and are
documented once in [`rules/machine-tools.md`](rules/machine-tools.md) — do not
restate them here.

### Pre-approved mutations

- Creating and editing files inside this repo, including thesis prose in
  `docs/thesis/`
- Adding a dependency to this repo's own manifest, and installing into this
  repo's own local environment (`node_modules`, `.venv`) — never globally
- Applying formatter output and auto-fixable lint findings to files you changed
- Writing generated artifacts (plots, reports, trial logs, captured traces) to a
  gitignored path — `reports/`, `data/raw/` — never into `docs/my-specs/`

### Requires confirmation — always ask first

- **Any run against a hostname that is not `localhost`.** Vendor demo pages are
  in scope for this research, but only under the protocol in
  [`rules/13-research-ethics.md`](rules/13-research-ethics.md): named by Lukas,
  one target at a time, low volume, provenance logged. A live deployment
  belonging to someone else is not covered by that and needs its own
  authorisation.
- Deleting any file, and any edit to `docs/my-specs/*` — those are the design,
  and a spec quietly rewritten to match the code can no longer catch anything
- **Writing a number into `docs/thesis/` that no committed run produced.**
  Editing thesis prose is pre-approved; inventing, rounding-in-your-favour or
  carrying forward a stale figure is not. [`rules/07-results.md`](rules/07-results.md)
- Publishing, exporting or committing a ready-to-run solver for a specific live
  service — the thesis reports rates and features, not recipes
- `git push`, `git push --force`, branch deletes — **never commit unless the user
  explicitly asks**
- Anything touching secrets, TLS material, tokens, or credential files —
  including model-provider API keys. A secret never enters this repo in
  plaintext; if one must be versioned at all it is SOPS+age —
  [`rules/12-security.md`](rules/12-security.md).

When in doubt: ask. A wrong turn in code is cheap and reversible; a wrong number
in a thesis is neither, because it is defended in public by a human who trusted
where it came from.
