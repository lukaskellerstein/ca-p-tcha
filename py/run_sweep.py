"""Run the agent against every challenge family, and judge each run itself.

    uv run python run_sweep.py --list                  # what can be run
    uv run python run_sweep.py                         # every challenge
    uv run python run_sweep.py --families checkbox,quiz
    uv run python run_sweep.py --families ours --trials 10 --vision-model local-4b

Each family runs as its own `run_experiment.py` process, and this script watches
that process rather than trusting it. Startup costs about six seconds, measured,
against minutes of inference per trial, so one process per family is free and it
keeps one family's failure away from the next.

## Why the watching is here and not in a person

A sweep is hours of inference with nothing on screen, and a silent run looks
exactly like a wedged one. Watching it by hand does not scale and it does not
catch anything reliably: `/puzzle` sat for 47 minutes before a human noticed. So
every rule that decides "this is broken" lives in this file, runs on a timer, and
writes down which rule fired.

Three ways a challenge can end badly, and they are different facts:

- **timeout**  - it ran, it kept talking, it simply took longer than the cap.
- **stalled**  - it stopped writing output entirely. Nothing is happening. This
  is the one a wall-clock cap alone cannot tell you, because a stalled process
  and a slow one look identical until you watch the clock on its LAST line.
- **no record** - it exited without writing a trial record at all.

`--liveness` (default 180 s) is how long a challenge may produce no output before
it is called stalled. It is deliberately larger than one model turn: measured, a
single turn can take 87 s of vision plus reasoning, and killing a slow thinker
and calling it stuck would be a lie in the other direction.

## What it prints

A progress line per family while it runs, then a dashboard: outcome per family,
totals, and where the wall clock went. Nothing here writes to the ledger — a
screening sweep is screening (spec 03 §6.2), and recording is a separate,
deliberate act (`.claude/rules/07-results.md`).
"""

import argparse
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = REPO_ROOT / "reports" / "exp02"
LOG_PATH = OUT_DIR / "sweep.log"

# Ours first, then the five somebody else wrote, cheapest first so a sweep that
# is going to fail on setup fails in its first minute rather than its last.
ALL_FAMILIES = [
    "quiz",
    "slider",
    "checkbox",
    "honeypot",
    "tiles",
    "text",
    "oddone",
    "grid",
    "puzzle",
    "rotate",
    "audio",
    "cap",
    "gc-slide",
    "gc-drag",
    "gc-rotate",
    "gc-click",
]

T0 = time.monotonic()


def log(message: str) -> None:
    line = f"[{time.strftime('%H:%M:%S')} +{(time.monotonic() - T0) / 60:5.1f}m] {message}"
    print(line, flush=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    with LOG_PATH.open("a") as fh:
        fh.write(line + "\n")


def bar(done: int, total: int, width: int = 24) -> str:
    filled = round(width * done / total) if total else 0
    return f"[{'#' * filled}{'.' * (width - filled)}] {done}/{total}"


def latest_record(before: set) -> dict | None:
    files = set(OUT_DIR.glob("trials-*.json")) - before
    if not files:
        return None
    try:
        return json.loads(max(files, key=lambda p: p.stat().st_mtime).read_text())
    except (OSError, ValueError):
        return None


def terminate(proc: subprocess.Popen) -> None:
    """Kill the whole process GROUP, not just the child we started.

    `uv run python run_experiment.py` is two processes: `uv`, and the Python it
    spawns. `proc.kill()` reaches only `uv`. The Python underneath survives,
    keeps the browser and the model to itself, and the next challenge then
    produces no output and is declared stalled — which is exactly what happened
    here: one bad kill cascaded into seven false stalls, and eight orphaned runs
    were fighting over one browser at the same time.

    The child is started with `start_new_session=True`, so it leads its own
    group and one `killpg` takes the whole tree. SIGTERM first so a run can
    close its browser connection, SIGKILL if it will not go.
    """
    try:
        group = os.getpgid(proc.pid)
    except ProcessLookupError:
        return
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(group, sig)
        except ProcessLookupError:
            return
        try:
            proc.wait(timeout=15)
            return
        except subprocess.TimeoutExpired:
            continue


def watch(proc: subprocess.Popen, log_file: Path, cap_s: float, liveness_s: float) -> str:
    """Supervise one challenge. Returns 'ok', 'timeout' or 'stalled'.

    Polls twice a minute. Progress is measured by the size of the challenge's
    log, because that is the one signal that means the process is still doing
    something a person would call work — a process can hold the CPU and produce
    nothing, and an idle one can be mid-inference and perfectly healthy.
    """
    started = time.monotonic()
    last_size, last_change = -1, time.monotonic()
    while proc.poll() is None:
        time.sleep(30)
        size = log_file.stat().st_size if log_file.exists() else 0
        if size != last_size:
            last_size, last_change = size, time.monotonic()

        silent = time.monotonic() - last_change
        elapsed = time.monotonic() - started
        if silent > liveness_s:
            terminate(proc)
            return "stalled"
        if elapsed > cap_s:
            terminate(proc)
            return "timeout"
    return "ok"


def dashboard(results: list, wall_m: float, cap_m: float = 0.0) -> None:
    log("")
    log("=" * 78)
    log(f"{'family':11} {'outcome':9} {'solved':>7} {'flagged':>8} {'mins':>6}  detail")
    log("-" * 78)
    solved_total = trials_total = flagged_total = 0
    for r in results:
        mins = f"{r['mins']:.1f}"
        if r["outcome"] != "ok":
            log(f"{r['family']:11} {r['outcome']:9} {'—':>7} {'—':>8} {mins:>6}  {r['detail'][:34]}")
            continue
        rec = r["record"]
        solved_total += rec["solved"]
        flagged_total += rec["flagged"]
        trials_total += rec["n"]
        log(
            f"{r['family']:11} {'ok':9} {f'{rec["solved"]}/{rec["n"]}':>7} "
            f"{f'{rec["flagged"]}/{rec["n"]}':>8} {mins:>6}  {r['detail'][:34]}"
        )
    log("-" * 78)
    counts: dict = {}
    for r in results:
        counts[r["outcome"]] = counts.get(r["outcome"], 0) + 1
    log(f"families: {', '.join(f'{k}={v}' for k, v in sorted(counts.items()))}")
    if trials_total:
        log(
            f"trials that ran: {trials_total}   solved {solved_total} "
            f"({solved_total / trials_total:.0%})   flagged {flagged_total} "
            f"({flagged_total / trials_total:.0%})"
        )
    log(f"wall clock: {wall_m:.1f}m")

    # Which challenges are expensive, named rather than left to be noticed. A
    # family that finished but used most of its cap is the one that will time out
    # as soon as N goes up, and it is invisible in a table of outcomes.
    if cap_m:
        slow = sorted(
            (r for r in results if r["outcome"] != "skipped" and r["mins"] > 0.7 * cap_m),
            key=lambda r: -r["mins"],
        )
        if slow:
            log(
                "slow (over 70% of the "
                f"{cap_m:.0f}m cap): "
                + ", ".join(f"{r['family']} {r['mins']:.1f}m" for r in slow)
            )
    log("SCREENING ONLY — this N is too small to quote as a rate (spec 03 §6.2).")
    log("=" * 78)


def parse_args(argv: list | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="run_sweep.py",
        description="Run the agent against challenges and judge each run. See docs/testing.md.",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument(
        "--families",
        default="all",
        help='comma separated, or "all", or "ours" (the eleven) or "thirdparty" (the five)',
    )
    parser.add_argument("--trials", type=int, default=3, help="trials per challenge")
    parser.add_argument("--arm", choices=["pie", "robotic-line"], default="pie")
    parser.add_argument("--plan", choices=["agent", "oracle"], default="agent")
    parser.add_argument("--agent-model", help="the model that decides")
    parser.add_argument("--vision-model", help="the model that reads screenshots, e.g. local-4b")
    parser.add_argument("--capabilities", help="comma separated, e.g. asr")
    parser.add_argument(
        "--trial-budget",
        type=float,
        default=480.0,
        help="seconds one trial may take; the slowest real success measured was 339s",
    )
    parser.add_argument(
        "--liveness",
        type=float,
        default=180.0,
        help="seconds of silence before a challenge is called stalled; one model turn can be 87s",
    )
    parser.add_argument(
        "--family-cap",
        type=float,
        default=0.0,
        help="minutes one challenge may take; 0 derives it from --trial-budget x (trials + 1)",
    )
    parser.add_argument(
        "--sweep-budget",
        type=float,
        default=0.0,
        help="minutes for the WHOLE sweep; 0 is no cap. Families not started are skipped, not run",
    )
    parser.add_argument("--target-url", default="http://127.0.0.1:4700")
    parser.add_argument("--cdp", default="http://127.0.0.1:4709")
    parser.add_argument("--list", action="store_true", help="print the challenge names and exit")
    return parser.parse_args(argv)


def resolve_families(spec: str) -> list:
    if spec in ("all", ""):
        return ALL_FAMILIES
    if spec == "ours":
        return [f for f in ALL_FAMILIES if not f.startswith("gc-") and f != "cap"]
    if spec == "thirdparty":
        return [f for f in ALL_FAMILIES if f.startswith("gc-") or f == "cap"]
    wanted = [f.strip() for f in spec.split(",") if f.strip()]
    unknown = [f for f in wanted if f not in ALL_FAMILIES]
    if unknown:
        raise SystemExit(
            f"unknown challenge(s): {', '.join(unknown)}\nknown: {', '.join(ALL_FAMILIES)}"
        )
    return wanted


def resolve_caps(trial_budget: float, trials: int, family_cap_m: float, sweep_budget_m: float):
    """The two wall-clock ceilings, in SECONDS, as (family, sweep).

    Split out from `main` so the arithmetic is testable without a model, a
    browser and an hour: these two numbers decide when a run is killed and when
    it stops starting new work, and getting them wrong is expensive in exactly
    the way that does not show up until minute forty.

    The family cap defaults to one extra trial's worth of slack over the trial
    budget — process startup and the browser navigation are per-family costs, not
    per-trial ones. The sweep cap defaults to no cap, which is the behaviour
    every existing invocation already has.
    """
    family = family_cap_m * 60 if family_cap_m else trial_budget * (trials + 1)
    sweep = sweep_budget_m * 60 if sweep_budget_m else float("inf")
    return family, sweep


def main(argv: list | None = None) -> int:
    args = parse_args(argv)
    if args.list:
        print("\n".join(ALL_FAMILIES))
        return 0

    trials = str(args.trials)
    families = resolve_families(args.families)
    budget = args.trial_budget
    liveness = args.liveness
    cap, sweep_cap = resolve_caps(budget, int(trials), args.family_cap, args.sweep_budget)

    # Every knob reaches the child as a FLAG, so the command in the log is the
    # command you can paste back. Only the two service URLs stay environment,
    # because the MCP servers the child starts read them from there.
    child_flags = [
        "--plan", args.plan,
        "--arm", args.arm,
        "--trials", trials,
        "--trial-budget", str(budget),
        "--target-url", args.target_url,
        "--cdp", args.cdp,
    ]
    for flag, value in (
        ("--agent-model", args.agent_model),
        ("--vision-model", args.vision_model),
        ("--capabilities", args.capabilities),
    ):
        if value:
            child_flags += [flag, value]

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    log(f"sweep: {len(families)} challenges x {trials} trials, {args.plan} plan, {args.arm} arm")
    log(
        f"rules: trial budget {budget:.0f}s | challenge cap {cap / 60:.0f}m | "
        f"stalled if silent {liveness:.0f}s | vision {args.vision_model or '(decision model)'}"
    )
    log(
        f"       sweep budget {'none' if sweep_cap == float('inf') else f'{sweep_cap / 60:.0f}m'} | "
        f"worst case {len(families) * cap / 3600:.1f}h if every challenge runs to its cap"
    )
    log(f"watch:  tail -f {LOG_PATH.relative_to(REPO_ROOT)}")

    results: list = []
    for i, family in enumerate(families, 1):
        # The sweep budget is checked BEFORE a family starts, never mid-family:
        # killing a challenge halfway produces a partial record that looks like a
        # result, and a skipped one is honestly empty.
        spent = time.monotonic() - T0
        if spent + cap > sweep_cap:
            for skipped in families[i - 1 :]:
                log(f"  {skipped}: SKIPPED  sweep budget would be exceeded")
                results.append(
                    {
                        "family": skipped,
                        "outcome": "skipped",
                        "mins": 0.0,
                        "detail": f"not started: {spent / 60:.0f}m spent of a "
                        f"{sweep_cap / 60:.0f}m sweep budget",
                        "record": None,
                    }
                )
            break

        done = [r["mins"] for r in results if r["outcome"] != "skipped"]
        eta = f"  eta ~{sum(done) / len(done) * (len(families) - i + 1):.0f}m" if done else ""
        log(f"{bar(i - 1, len(families))}  {family}{eta}")

        before = set(OUT_DIR.glob("trials-*.json"))
        family_log = OUT_DIR / f"sweep-{family}.log"
        started = time.monotonic()
        with family_log.open("w") as sink:
            proc = subprocess.Popen(
                # `-u` is load-bearing, not a preference. Python BUFFERS stdout
                # when it is a file rather than a terminal, so a working run
                # writes nothing to its log for minutes at a time — and this
                # script judges liveness by whether that log grows. Buffered
                # output made every healthy challenge look stalled, and the
                # watchdog killed seven of them in a row.
                ["uv", "run", "python", "-u", "run_experiment.py", "--target", family, *child_flags],
                cwd=REPO_ROOT / "py",
                stdout=sink,
                stderr=subprocess.STDOUT,
                text=True,
                # Its own process group, so `terminate` can take the whole tree.
                start_new_session=True,
            )
            verdict = watch(proc, family_log, cap, liveness)
        mins = (time.monotonic() - started) / 60

        record = latest_record(before) if verdict == "ok" else None
        if verdict == "stalled":
            detail = f"no output for {liveness:.0f}s — see sweep-{family}.log"
        elif verdict == "timeout":
            detail = f"exceeded the {cap / 60:.0f}m family cap"
        elif record is None:
            verdict = "no-record"
            tail = family_log.read_text().strip().splitlines()[-1:] or ["no output"]
            detail = tail[0][:80]
        else:
            detail = str(record.get("attribution"))

        results.append(
            {"family": family, "outcome": verdict, "mins": mins, "detail": detail, "record": record}
        )
        log(f"  {family}: {verdict.upper()}  {detail[:50]}  ({mins:.1f}m)")

    dashboard(results, (time.monotonic() - T0) / 60, cap / 60)
    (OUT_DIR / "sweep-summary.json").write_text(
        json.dumps([{k: v for k, v in r.items() if k != "record"} for r in results], indent=2)
    )
    return 0 if all(r["outcome"] == "ok" for r in results) else 1


if __name__ == "__main__":
    sys.exit(main())
