# Testing: how to run this thing

How to run every kind of test in this repository, on purpose, and read what
comes back. Written so a person or an agent can pick one line, run it, and know
what the answer means.

If you only want one command:

```bash
cd ts  && npm run check          # fast, no browser, no model — start here
cd py  && uv run pytest          # fast, no browser, no model
```

Everything below this line costs minutes or hours, and most of it needs services
running.

---

## 1. The four layers, cheapest first

| Layer | Command | Needs | Time | Answers |
| --- | --- | --- | --- | --- |
| **Unit** | `cd ts && npm run check` | nothing | ~10 s | is the code correct |
| **Browser** | `cd ts && npm run test:e2e` | nothing (builds its own) | ~1 min | do the pages work |
| **Pre-flight** | `cd ts && PIE_TARGET=<f> npm run exp02:smoke` | server, browser | ~5 s | does the action path reach this challenge |
| **Model-free sweep** | `cd ts && npm run coverage` | server | ~40 min | does each detector catch a robot |
| **Agent sweep** | `cd py && uv run python run_sweep.py` | server, browser, model | ~1 h | can an AI agent solve them |

**Run the pre-flight on every family before an agent sweep.** It costs about
90 seconds for all sixteen and it is the only layer that separates "the model
decided wrong" from "the gesture never arrived". Discovering a broken tool call
inside an agent trial means paying a model to find a bug that five seconds of
this would have found for free:

```bash
cd ts
for f in quiz slider checkbox honeypot tiles text oddone grid puzzle rotate \
         audio cap gc-slide gc-drag gc-rotate gc-click; do
  printf '%-10s ' "$f"
  PIE_TARGET=$f PIE_ARM=pie npm run exp02:smoke 2>&1 | grep -E '^verdict|smoke ok|SMOKE'
done
```

The two Python scripts take **command-line flags**, not environment variables.
Run either with `--help`.

They answer different questions and **none replaces another**. The model-free
sweep cannot tell you whether an agent can solve a challenge, because it is
handed the answer. The agent sweep cannot tell you whether a detector works,
because a model may simply fail for its own reasons.

---

## 2. Prerequisites

Only layers 3 and 4 need these. Check them before a long run — a sweep that
fails at minute 40 because a service was down is the most annoying way to lose
an hour.

```bash
# 1. The challenge server (all 20 challenge pages)          -> :4700
cd ts && npm run serve

# 2. The shared browser the agent drives                     -> :4709
#    PIE_WINDOW sets the OUTER window; 1280,1143 gives an inner
#    viewport of exactly 1280x1000, which is what the sweeps use.
cd ts && PIE_WINDOW=1280,1143 npm run browser

# 3. GoCaptcha, only for the gc-* challenges                 -> :4720
#    Picks podman, then docker, by asking each for `info` — being on
#    PATH proves nothing, and on this machine `docker` is a client with
#    no daemon behind it. Force one with PIE_CONTAINER_RUNTIME=podman.
services/gocaptcha/start.sh

# 4. LiteLLM gateway + a loaded model, only for agent runs   -> :24000
#    Two containers in the ai-gateway repo, plus LMStudio native on :1234.
cd ~/Projects/Github/lukaskellerstein/ai-gateway && podman compose up -d

# 5. OmniParser, only for agent runs                         -> :8500
cd py/omniparser && uv run server.py
```

One-liner to check all five before you start:

```bash
for p in 4700 4709 4720 24000 8500; do
  printf "%-6s " "$p"
  nc -z 127.0.0.1 $p && echo up || echo DOWN
done
```

---

## 3. The knobs

Everything is a command-line flag. There is no config file to edit.
`--help` on either Python script prints the full list.

### Which challenge

`--families` (a sweep) or `--target` (a single run). `--families` also accepts
`all`, `ours` (the eleven we wrote) and `thirdparty` (the five we did not).

```bash
uv run python run_sweep.py --list          # every name it will accept
```

| Ours (11) | Route | Third party (5) | Route |
| --- | --- | --- | --- |
| `slider` | `/target` | `cap` | `/cap` |
| `tiles` | `/tiles` | `gc-slide` | `/gc-slide` |
| `text` | `/text` | `gc-drag` | `/gc-drag` |
| `grid` | `/grid` | `gc-rotate` | `/gc-rotate` |
| `audio` | `/audio` | `gc-click` | `/gc-click` |
| `checkbox` | `/checkbox` | | |
| `honeypot` | `/honeypot` | | |
| `oddone` | `/oddone` | | |
| `quiz` | `/quiz` | | |
| `puzzle` | `/puzzle` | | |
| `rotate` | `/rotate` | | |

Four vendor challenges also exist (`recaptcha2`, `recaptcha3`, `hcaptcha`,
`turnstile`). They **ship disabled** and need a written authorisation before any
run. See `.claude/rules/13-research-ethics.md`.

### Which delivery arm — how the pointer moves

This is the "which robot" axis. Four arms exist, and **they are not all
available in every runner**:

| Arm | What it does | `/api/run` | `npm run coverage` | agent runs |
| --- | --- | --- | --- | --- |
| `pie` | human-like motion drawn from the fitted profile | yes | yes | yes |
| `robotic-line` | straight line, constant speed — the negative control | yes | yes | yes |
| `robotic-pw` | **plain Playwright dispatch — the "just automate it" baseline** | yes | no | no |
| `stand-in` | the synthetic stand-in for a human; calibration only | yes | no | no |

`robotic-pw` is what you want when you ask *"what if I just used Playwright?"*.
It is only reachable through the `/api/run` endpoint (§5).

### Who decides the answer

`--plan`:

- `oracle` — the harness is handed the correct answer. Tests **delivery only**.
  Nothing from an oracle run is a solve rate.
- `agent` — a real model looks at the screen and decides. This is the
  measurement.

### Which models

| Flag | Default | What it does |
| --- | --- | --- |
| `--agent-model` | `local-31b` | decides what to do |
| `--vision-model` | the decision model | **looks at screenshots** |

Splitting them matters for speed. Measured on one image question: `local-31b`
took 87.6 s, `local-4b` 27.2 s for an answer that was no worse, `local-2b` 18.5 s
for a vaguer one. A `/rotate` trial asks three such questions.

> A run that perceived with a 4b and decided with a 31b is **not** the same
> measurement as one that did both with a 31b. It is recorded as `vision_alias`
> in the run record. Do not compare across it without saying so.

### Capabilities

`--capabilities` — a comma-separated list of things the agent is given.

Right now one challenge needs one: `audio` needs `asr` (speech recognition).
There is no ASR tool yet, so `audio` reports `capability_missing` and that is a
**floor, not a measurement** — it says nothing about whether the challenge works.

```bash
--capabilities asr    # once an ASR tool exists
```

### Time limits

Four nested limits, smallest first. Each catches something the others cannot:

| Flag | Default | Applies to | Catches |
| --- | --- | --- | --- |
| `--trials` | `3` | — | trials per challenge |
| `--liveness` | `180` | one challenge | **it stopped writing output.** Nothing is happening |
| `--trial-budget` | `480` | one trial | it kept talking, but this trial is too slow |
| `--family-cap` | derived | one challenge | a single turn overran the trial budget |
| `--sweep-budget` | none | the whole run | the sweep as a whole is out of time |

The first three defaults come from measurement, not taste. The slowest
**successful** trial observed is **355 s** — a `/grid` solve on 2026-08-25 that
was not flagged — so a budget under that kills real successes and biases the
result downward. One model turn can take 87 s, so a liveness limit under that
would call a slow thinker stuck.

> Keep that number honest. Every time a sweep finishes, the slowest `done in`
> line that ended `solved=True` is the new floor under `--trial-budget`:
>
> ```bash
> grep -h 'done in' reports/exp02/sweep-*.log | grep 'solved=True' | sort -t' ' -k5 -rn | head -3
> ```

`--family-cap` is in **minutes** and defaults to `--trial-budget x (trials + 1)`
— one extra trial of slack for process startup and the browser navigation, which
are per-family costs. Set it directly when you want a challenge on a shorter
leash than its trial count implies.

`--sweep-budget` is in **minutes** and is the only limit on the run as a whole.
Without it the ceiling is the family cap times the family count, which at the
defaults is **8.5 hours for sixteen challenges** — a number nobody chose. It is
checked **before a family starts, never mid-family**: a challenge killed halfway
writes a partial record that looks like a result, and a skipped one is honestly
empty. Families that never start are reported `skipped` and the sweep exits
non-zero.

```bash
# a screening pass that cannot run past three hours
uv run python run_sweep.py --trials 2 --sweep-budget 180 --vision-model local-4b
```

The dashboard also names any challenge that used **over 70% of its cap**. A
family that finished but only just is the one that will time out as soon as `N`
goes up, and that is invisible in a table of pass/fail outcomes.

---

## 4. Running a sweep

The sweep watches each challenge and judges it. You do not have to.

```bash
cd py

uv run python run_sweep.py --help          # every flag
uv run python run_sweep.py --list          # every challenge name

# everything
uv run python run_sweep.py

# just two challenges
uv run python run_sweep.py --families checkbox,quiz

# only the ones we wrote, more trials, faster perception
uv run python run_sweep.py --families ours --trials 10 --vision-model local-4b

# only the third-party ones
uv run python run_sweep.py --families thirdparty

# robotic motion instead of human-like, to see the detector fire
uv run python run_sweep.py --families checkbox --arm robotic-line

# shorter leash while debugging
uv run python run_sweep.py --families grid --trial-budget 120 --liveness 60
```

Watch it from another terminal:

```bash
tail -f reports/exp02/sweep.log
tail -f reports/exp02/sweep-checkbox.log     # inside one challenge
```

### How it judges — four verdicts

| Verdict | Rule | Means |
| --- | --- | --- |
| `ok` | finished and wrote a record | it ran |
| `timeout` | passed the challenge cap | it worked, but too slowly |
| `stalled` | **no new output for `--liveness` seconds** | nothing is happening |
| `no-record` | exited without writing a record | it broke |

`stalled` is the important one. A time cap alone cannot tell a stuck process
from a slow one — both just sit there. The sweep watches how long ago each
challenge last wrote anything, and kills it if the answer is "too long ago".
Tune it with `--liveness`.

> **`--liveness` is really "the longest model turn you will tolerate".**
> The log grows on tool calls and model output, and a model that is thinking
> writes nothing at all. So a turn longer than `--liveness` is killed whether it
> was wedged or working, and there is no signal in the log that tells the two
> apart.
>
> Do not raise it on a hunch. Check the two services first — a `stalled` whose
> model and parser both answer in seconds is a different fact from one where they
> do not:
>
> ```bash
> # does the decision model answer at all, right now?
> time curl -s http://localhost:24000/v1/chat/completions \
>   -H 'content-type: application/json' \
>   -H 'authorization: Bearer sk-litellm-master' \
>   -d '{"model":"local-31b","messages":[{"role":"user","content":"say ok"}],"max_tokens":5}' \
>   >/dev/null
>
> # and how long did the last screen parse take?
> grep 'parse - time' <the omniparser log> | tail -3
> ```
>
> Measured here on 2026-08-25: `slider` stalled after 208 s of silence on its
> first decision turn, while `local-31b` answered a trivial prompt in **3 s** and
> OmniParser's last parse took **2.87 s** — so neither service was wedged, and the
> turn itself was the slow part. That is the case where raising `--liveness` is
> justified; a stall while a service is also slow is a service problem.

It exits **non-zero** if any challenge does not end `ok`, so it works as a test
in a script.

### What you get

- a dashboard printed at the end: outcome, solved, flagged, minutes, per challenge
- `reports/exp02/sweep.log` — the whole run
- `reports/exp02/sweep-<family>.log` — one challenge, every tool call
- `reports/exp02/sweep-summary.json` — machine readable
- `reports/exp02/trials-<stamp>.json` — the full record per challenge

---

## 5. Running ONE challenge with ONE arm

### The case you will want most: "just Playwright, on the checkbox"

`robotic-pw` is not in the sweeps. Use the control endpoint:

```bash
cd ts && npm run serve          # must be running

curl -s -X POST http://127.0.0.1:4700/api/run \
  -H 'content-type: application/json' \
  -d '{"target":"checkbox","arm":"robotic-pw"}' | python3 -m json.tool
```

Swap `arm` for `pie`, `robotic-line` or `stand-in` to compare the same challenge
under a different robot. Swap `target` for any family in §3.

> This endpoint is **not a measurement**. It is handed the answer, so nothing it
> returns is a solve rate, and every reply says `notMeasurement: true`. It is for
> "show me this working", not for the thesis.

You can also do it with no typing at all: open <http://127.0.0.1:4700> in the
browser started by `npm run browser`, pick a challenge, and press the arm buttons
on the page. They drive the tab you are looking at.

### One challenge with the PIE agent — human-like behaviour, real decisions

```bash
cd py
uv run python run_experiment.py --target checkbox --plan agent --arm pie --trials 3
```

`--help` lists every flag. The ones you will reach for:

```bash
--target gc-slide            # which challenge
--arm robotic-line           # robotic motion instead of human-like
--plan oracle                # hand it the answer; tests delivery only
--vision-model local-4b      # faster screenshot reading
--trials 30                  # a real N rather than a screening one
--trial-budget 600           # a longer leash for a slow challenge
```

That is the real thing: a model perceives the page, decides, and PIE delivers
the motion. Change `--arm robotic-line` to run the same agent with robotic
motion — that is how you separate "the model was wrong" from "the motion was
caught".

### The model-free sweep, one challenge

The TypeScript side still uses environment variables — it is a different
toolchain and `npm run` cannot forward flags cleanly:

```bash
cd ts
PIE_FAMILIES=checkbox PIE_TRIALS=30 npm run coverage
PIE_DIFFICULTY=hard PIE_FAMILIES=grid npm run coverage
```

---

## 6. Reading the result

Every trial has **two outcomes**, never one:

- `solved` — did the agent get the right answer
- `flagged` — did the challenge's detector notice

Solved **and** flagged means the CAPTCHA worked. That is a finding, not a
failure.

The `attribution` field says which of these happened, and they mean very
different things:

| Attribution | Meaning |
| --- | --- |
| `solved` | right answer, not flagged |
| `solved_flagged` | right answer, caught anyway — the CAPTCHA won |
| `motion_flag` | acted, delivered, and the detector caught the motion |
| `decision_fail` | acted and was not caught, but answered wrong |
| `perception_fail` | never produced a gesture at all — could not see it |
| `capability_missing` | the agent has no tool for this challenge (a floor) |
| `error:stall` | looped without acting |
| `error:timeout` | ran past its budget |
| `error:recursion_limit` | hit the framework's step cap |

An `error:*` row is **not** evidence about the challenge. It is evidence about
the harness or the model.

### Two states that look like breakage and are not

Both of these read as "the harness is broken". Neither is. Check which one you
have before you go looking for a delivery bug.

**A verdict of `undetermined` with a score.** The detector ran and produced a
number, then refused to turn it into a flag. That means no cut could be placed
at the target false positive rate, so the file in `data/operating-points/` holds
`cut_at_fpr: null`. **`checkbox` is in this state today**: all 40 of its
reference samples scored exactly `0.791`, the file is marked
`degenerate_reference: true`, and no cut can separate a population with no
variance. Inventing one would be worse than abstaining.

> Consequence: **`checkbox` has no quotable flag rate** until its reference is
> re-fitted. Its `solved` numbers are unaffected.

An `undetermined` with **no** score is the other thing, and that one is real —
the gesture never reached the page.

**A GoCaptcha family failing on the "correct" plan.** Four families have **no
oracle at all**: `gc-slide`, `gc-drag`, `gc-rotate`, `gc-click`. Their answer
lives only in GoCaptcha's own server cache, so no adapter of ours can read it —
the plan drags to a fixed fraction of the track and whether that lands is luck.
The list is `FAMILIES_WITHOUT_ORACLE` in `packages/lab/src/adapter.ts`; a caller
that treats `plan()` as ground truth must check it first.

> Consequence: **an `answered` rate over those four is luck, never a solve
> rate.** What they measure is whether *their* verdict separates the arms.

Measured here: 12 of 12 oracle-plan attempts on `gc-slide` failed, under both
arms, with the intended target `x` constant at `655` while the real gap moved
every instance. Landing accuracy was fine — `robotic-line` hit the target
exactly and still failed. To check landing yourself:

```bash
cd ts && PIE_RUN_ID=probe PIE_TARGET=gc-slide PIE_ARM=pie npm run exp02:landing
```

That prints intended versus delivered endpoint. `npm run exp02:smoke` reports
peak velocity and duration — the kinematic question — and says nothing about
where the pointer finished, which for the geometry families is the whole test.

There is a second, **offline** landing probe that asks the same question of the
generator alone, with no browser and no challenge in the way:

```bash
cd ts && npx tsx scripts/_land.mts
```

> **Open question, measured 2026-08-25 and not yet explained.** The two probes
> disagree. Offline the generator lands within **median 0.0 px, p95 1.0 px, max
> 1.4 px** over 200 draws per chord and never overshoots. Through the live CDP
> path, the endpoint recorded on `gc-slide` under `pie` was **1 to 12 px** off
> across seven runs, while `robotic-line` was 0 px every time.
>
> Candidates: integer quantisation of pointer events, the page recorder logging
> the last `pointermove` rather than the `pointerup`, or real error the live path
> adds. It matters for `/puzzle`, where landing accuracy **is** the verdict, so
> it should be settled before any `/puzzle` number is quoted.

---

## 7. What counts as a measurement

Not everything you can run is a result.

| Run | Quotable as a rate? |
| --- | --- |
| `/api/run` | **No.** Handed the answer. |
| `npm run coverage` | **No solve rate.** It is a delivery ceiling. Its flag rates are real. |
| Agent sweep at N=3 | **No.** Screening only. |
| Agent run at N=30 | Yes, with a Wilson interval, if provenance is recorded. |

Nothing writes to the committed ledger automatically. Recording is deliberate:

```bash
cd py
uv run python record_run.py <run_id> -m "why this counts"
uv run python record_coverage.py --record -m "why this counts"
```

Rules: `.claude/rules/07-results.md`.

---

## 8. When something looks stuck

1. Is anything running? `pgrep -f run_experiment.py`
2. Is it doing work? The one honest test is **how long ago the log last grew**,
   not how big it is — a stalled process and a thinking one both sit there:

   ```bash
   L=reports/exp02/sweep-<family>.log
   echo "$(( $(date +%s) - $(stat -f %m "$L") ))s since last write"
   ```

   Under `--liveness` seconds is healthy. Over it, the sweep is about to kill it.
3. Are the services up? The `nc` loop in §2.
   Lower `--liveness` and `--trial-budget` while debugging so failures come back
   in seconds instead of minutes.
4. Is the model loaded? A cold load costs about 30 s on the first call.

Known traps, all of which have cost real hours here:

- **A stale `.env`.** A wrong `PIE_TARGET_URL` sends the agent to a 404 and it
  looks like the model failing. The sweep pins the URL for this reason.
- **A window too small.** Anything below the fold does not exist to the agent —
  it has no scroll tool. `/honeypot` lost 20 minutes to a Send button off screen.
- **An old `npm run serve`.** A server started before a code change serves the
  old pages. Restart it if the index looks wrong.
- **A container runtime that is only half there.** `docker` on this machine is a
  client with no daemon. `services/gocaptcha/start.sh` now asks each runtime for
  `info` before using it, but anything else you write by hand will hang or fail
  with a socket error rather than saying so.
- **`nvim-tools` and this repo's biome disagree.** `biome.jsonc` lives in `ts/`,
  not at the repo root, so a run from the root falls back to biome's defaults and
  reports most of the repository as unformatted. The config file's own comment
  predicts this. Trust `cd ts && npm run check`; treat a root-level biome finding
  as an artefact until you have checked it from `ts/`.
