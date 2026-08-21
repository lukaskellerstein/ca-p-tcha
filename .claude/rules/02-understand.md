---
description: "Step 1: Understand — read code, ask questions, identify gaps before any implementation"
---

# Step 1: Understand

- Read relevant code and identify impacted areas
- Baseline the repo's existing problems with `nvim-tools --json --all`, so
  findings you introduce stay distinguishable from ones that were already there.
  For performance or RAM questions, `lukas-ps --json [name]` measures the real
  process tree. Both: [`machine-tools.md`](machine-tools.md).
- **If `LSP` is in your tool list, load it and use it** for every question about
  a symbol — where defined, who implements, who calls. It is deferred, so
  `ToolSearch("select:LSP")` comes first or it cannot be called at all. Absent
  from the list means this repo did not opt in: use `grep`.
  [`lsp.md`](lsp.md).
- Ask clarifying questions if requirements are ambiguous
- Identify gaps in the current design and opportunities for improvement
- Understand the requirement completely before proceeding
- **Find out whether the change produces a number.** If it could move an agent
  success rate, a flag rate, a discriminator AUC or a feature ranking, the
  experiment-design step applies ([`04-experiment.md`](04-experiment.md)) and the
  metric has to be fixed before you implement, not after you see the output
- **For bug reports**: reproduce the issue first to confirm the problem before
  attempting a fix.
  - **Deterministic layers** — the generator, the analyser, the discriminator:
    re-run with the same profile and the same seed and show the output. A
    kinematics bug that only appears in one draw is a distribution bug, not a
    crash, so re-run across seeds before concluding it is fixed.
  - **Agent layers** — anything with a model in the loop: a seed is not enough,
    and one failing run is not a reproduction. Pin the model id *and* version and
    the sampling parameters, run it N times, and quote how often it happened.
    "3/20, previously 0/20" is a bug report; "it failed once" is not.
