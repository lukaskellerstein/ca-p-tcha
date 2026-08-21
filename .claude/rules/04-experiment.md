---
description: "Step 3: Design the experiment — fix the question, metric, N and controls before running anything"
---

# Step 3: Design the Experiment

**Skip unless the change produces or changes a number.** Refactors, docs, typos
and build config go straight to Implement. Anything whose output could end up in
`docs/thesis/` — an agent success rate, a discriminator AUC, a feature ranking,
a timing distribution — does not.

The rule this step exists to enforce: **the metric is chosen before the run, not
after it.** Picking the statistic that happens to look good, or extending `N`
because the interval was not yet convincing, produces a number that no reviewer
should accept and that you cannot honestly defend.

## Write these down in the conversation before implementing

Six lines. If any cannot be answered, the experiment is not designed yet.

1. **Question.** One sentence, answerable by a number. "Does narrowband tremor
   lower slider-detector flag rate?" — not "is the tremor better?"
2. **Hypothesis and direction.** What you expect to happen, and roughly how much.
   A prediction you did not commit to cannot be wrong, which is the problem.
3. **Primary metric — exactly one.** Secondary metrics are fine and are reported
   as secondary. Two co-equal primaries is a licence to report whichever wins.
4. **N, and why that N.** For a rate, quote the Wilson half-width you are buying:
   30 trials at 50% is ±18 points, which cannot distinguish 40% from 60%. If the
   effect you predicted is smaller than the interval, the run is already decided.
5. **Controls.** At minimum a **negative control** (`packages/lab/src/baselines.ts`
   — a straight line at constant velocity; the pipeline must flag it, or every
   reassuring number it produced is worthless) and the **human baseline** the
   profile was fitted from. A positive control where one exists.
6. **Falsifier.** The result that would make you abandon the hypothesis. Write it
   before you see the data.

## Hold fixed, and record what you held

One variable moves per run. Everything else is provenance, and provenance that
was not written down at run time cannot be reconstructed afterwards:

| Field | Why it must be pinned |
|:--|:--|
| `seed` | the whole PRNG contract — `Math.random()` is banned for this reason |
| `profile_id` + whether it is `synthetic-fixture` | a stand-in profile is not a human, and every report must say so |
| `model` id **and** version/date | "the same model" silently changes underneath you; a bare family name is not a version |
| `temperature` / sampling params | an LLM agent is not reproducible from a seed alone |
| target commit + detector version | the thing being measured moved between runs more often than you would think |
| `N`, and trials actually completed | a crashed trial dropped from the denominator inflates the rate |
| target URL | localhost or the exact vendor page — [`13-research-ethics.md`](13-research-ethics.md) |

## An agent run is not deterministic, and the design must absorb that

PIE is reproducible from a seed. An LLM/VLM agent is not — same prompt, same
model, different answer. Consequences you design around rather than discover:

- **A single trial proves nothing**, in either direction. One solve is not a
  capability and one failure is not a defence.
- **Report an interval, never a bare rate.** `18/30` is `60% [42–75]`, and the
  interval is what the thesis argues from.
- **Separate the two failure modes.** An agent that failed to *perceive* the
  challenge and an agent whose *motion* was flagged are different results with
  different implications for CAPTCHA design. Log which one happened.
- **Cost is a real constraint.** Estimate tokens × N before the run, and say the
  estimate out loud if it is large. A 500-trial VLM sweep is a decision, not a
  detail.

## Then

Implement → [`05-implement.md`](05-implement.md). The result gets recorded in
[`07-results.md`](07-results.md), against the design you just wrote — including
when it disagrees with the hypothesis, which is the outcome most worth having.
