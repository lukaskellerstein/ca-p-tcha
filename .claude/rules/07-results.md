---
description: "Step 6: Record the result — provenance, honest reporting, and the rules for thesis prose"
---

# Step 6: Record the Result

**Skip unless the change produced or changed a number.** If you ran
[`04-experiment.md`](04-experiment.md), you run this.

## 6a. Report the result against the design, not against your hopes

Restate the six lines from step 3, then the outcome. In that order, so the
comparison is unavoidable:

> **Question.** Does narrowband tremor lower the slider detector's flag rate?
> **Predicted.** Yes, a few points.
> **Metric.** Flag rate over 30 trials, reference profile, seed 7.
> **Result.** 12/30 → 40% [25–58], against 15/30 → 50% [33–67] for white tremor.
> **Verdict.** Intervals overlap heavily. Not resolved at this N. Discriminator
> AUC did move, 0.943 → 0.884, which is the stronger signal here.

Three habits that make the difference between a result and an anecdote:

- **Quote the interval every time.** A bare percentage invites the reader to
  believe it to two significant figures.
- **A null result is a result.** "No detectable difference at N=30" is publishable
  and is the honest output of most runs. Deleting it and re-running with a
  different seed until it speaks is fabrication with extra steps.
- **Say when the run contradicts the hypothesis**, plainly, in the report to
  Lukas. That is the sentence with the most scientific value in the whole turn.

## 6b. A cited number needs a durable run record

`reports/` is gitignored, so the artefact that produced a figure disappears. What
survives has to be committed deliberately: a **run record** — the provenance
table from step 3 plus the headline numbers — not the whole HTML report.

The rule, regardless of where the ledger ends up living:

> **No number appears in `docs/thesis/` unless a committed run record produced
> it, and the record names the seed, the profile, the model version and the
> target.**

`docs/thesis/` does not exist yet. The commit that creates it decides the ledger
format and records that decision in [`01-project-config.md`](01-project-config.md) —
ask Lukas rather than inventing a layout mid-run.

## 6c. Rules for thesis prose

The thesis is the deliverable, and it is read by people who cannot re-run it.

| Rule | Failure it prevents |
|:--|:--|
| Every claim traces to a run record | a number that outlived the code that made it |
| Every figure regenerates from committed data by a committed script | a plot nobody can reproduce, including you, in six months |
| Hedging matches the interval | "substantially reduces" over two overlapping intervals |
| Limitations get their own section, written honestly | reviewers find them anyway, and then everything else looks worse |
| Stand-in data is labelled at every point of use | `metadata.source = "synthetic-fixture"` is not a human, and a reader skimming a table will not know |
| Cite the thing you read, not the thing that cited it | a chain of misquotation |
| Frame the contribution as defensive, because it is | the work is for building stronger CAPTCHAs; the paper should not read like a how-to |

**Do not publish a working bypass.** Report rates, features, ablations and what
they imply for CAPTCHA design. A ready-to-run solver against a named live service
is not a research artefact and does not go in the repo or the paper — see
[`13-research-ethics.md`](13-research-ethics.md).

**Do not edit a spec to agree with the code.** If the implementation diverged,
the divergence is a finding — record it in the report and in the thesis'
deviations section, and ask before touching `docs/my-specs/*`.

## Then

Report → [`08-report.md`](08-report.md).
