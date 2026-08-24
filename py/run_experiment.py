"""Experiment 02 orchestrator (spec 02 §7, §8).

Drives the trial loop: reset the target, let the agent perceive-and-decide (or,
in the oracle arm, hand it the plan), deliver through the PIE tools, then read
the verdict FROM THE INSTRUMENT — never from the agent — and record BOTH
outcomes (solved and flagged) with provenance.

Env (see .env.example): PIE_TARGET, PIE_ARM (pie|robotic), PIE_PLAN_SOURCE
(oracle|agent), PIE_TRIALS, PIE_AGENT_MODEL, PIE_CDP_ENDPOINT.

Prerequisites, up before this runs: `npm run serve` (target on :4700) and
`npx tsx ts/scripts/launch-browser.ts` (browser on :4709). LiteLLM must be live.
"""

import argparse
import asyncio
import hashlib
import json
import math
import os
import time
from pathlib import Path

from dotenv import load_dotenv
from langchain_core.messages import AIMessage, ToolMessage
from langchain_mcp_adapters.client import MultiServerMCPClient

from agent import build_agent, build_delegating_agent, read_prompt
from mcp_config import REPO_ROOT, server_config
from model import get_model
from perception import parse_screen, visual_query
from provenance import git_revision, model_provenance
from tools import (
    PIE_ACTIONS,
    POINTER_ROBOTIC,
    ROBOTIC_LINE,
    agent_tools,
    deliver_tools,
    orchestrator_tool,
    perceive_tools,
)


def _text(result) -> str:
    """Flatten an MCP/LangChain tool result to display text, whatever shape the
    adapter returns: a string, a content-block dict, a list of blocks, or a
    message object."""
    if isinstance(result, str):
        return result
    if isinstance(result, dict):
        if "text" in result:
            return str(result["text"])
        if "content" in result:
            return _text(result["content"])
        return json.dumps(result)
    if isinstance(result, (list, tuple)):
        return "".join(_text(x) for x in result)
    content = getattr(result, "content", None)
    return _text(content) if content is not None else str(result)


def tool_json(result, tool: str = "tool"):
    """Parse a JSON-returning tool result into a Python object, regardless of
    whether the adapter hands back a string, content blocks, or a parsed dict.

    A tool that failed comes back as an error string or as nothing at all, and
    letting that surface as a bare JSONDecodeError from deep in the stdlib hides
    which tool broke and what it said. The instrument's own failures have to be
    as legible as the agent's (§4.3).
    """
    if isinstance(result, dict) and not ({"text", "type", "content"} & set(result)):
        return result  # already a parsed data object
    text = _text(result)
    try:
        return json.loads(text)
    except (ValueError, TypeError) as exc:
        raise RuntimeError(
            f"MCP tool {tool!r} did not return JSON: {text[:500]!r} "
            f"(raw result: {result!r:.500})"
        ) from exc


# Challenges whose answer is a property no element list can carry: a border
# style, what an object *is*, how it is oriented, what a warped glyph says.
# Giving vision to a challenge that does not need it costs minutes per trial and
# buys nothing; withholding it from one that does guarantees a perception
# failure that is the harness's fault rather than the model's.
NEEDS_VISION = {
    "tiles",
    "grid",
    "oddone",
    "rotate",
    "text",
    "puzzle",
    # The GoCaptcha modes are photographs: where the gap is, how far the inner
    # disc is turned, which scattered icon matches the strip below. None of it
    # is in an accessibility box. `cap` is deliberately absent — it is a single
    # checkbox with nothing to recognise.
    "gc-slide",
    "gc-drag",
    "gc-rotate",
    "gc-click",
}


def needs_style_cues(target: str) -> bool:
    """Does this challenge hinge on something an element list cannot express?

    Tiles does: which tiles are marked is a border STYLE, invisible to a box
    list. The spec 03 families mostly do too — which tile holds a bicycle, which
    object faces left, what the glyphs say, where the notch is. The slider does
    not; it is handle-left, track-right, pure geometry. Nor do the two telemetry
    families, whose answer is trivial by construction.
    """
    return target in NEEDS_VISION


# Which action-tool family each arm hands the agent (spec 02 §5.2, §5.3). The
# oracle plan is coordinates, so it can only be dictated to a coordinate arm;
# Playwright's own tools address elements by ref and cannot take one.
ARM_PREFIX = {"pie": "pie", "robotic-line": "robotic"}


def box_arg(name: str, box: dict | None) -> str:
    """The element box, passed through so the oracle arm aims like the agent arm.

    Without it the pointer lands on the exact geometric centre every time, which
    is a tell in its own right (spec 01 §10) — and one that would show up as a
    difference between the arms rather than as the thing being measured.
    """
    if not box:
        return ""
    return (
        f", {name}={{\"x\": {box['x']:.1f}, \"y\": {box['y']:.1f}, "
        f"\"w\": {box['w']:.1f}, \"h\": {box['h']:.1f}}}"
    )


def describe_steps(steps: list, arm: str) -> str:
    prefix = ARM_PREFIX.get(arm)
    if prefix is None:
        raise ValueError(
            f"the oracle plan is a list of coordinates and arm {arm!r} has no coordinate "
            f"action tools. Use one of {sorted(ARM_PREFIX)}, or run this arm with "
            "PIE_PLAN_SOURCE=agent."
        )
    lines = []
    for i, s in enumerate(steps, 1):
        if s["kind"] == "drag":
            f, t = s["from"], s["to"]
            lines.append(
                f"{i}. drag: call {prefix}_drag(fromX={f['x']:.0f}, fromY={f['y']:.0f}, "
                f"toX={t['x']:.0f}, toY={t['y']:.0f}{box_arg('grabBox', s.get('grabBox'))})"
            )
        elif s["kind"] == "click":
            a = s["at"]
            lines.append(
                f"{i}. click: call {prefix}_click(x={a['x']:.0f}, y={a['y']:.0f}"
                f"{box_arg('hitBox', s.get('hitBox'))})"
            )
        elif s["kind"] == "move":
            t = s["to"]
            lines.append(
                f"{i}. move: call {prefix}_move(x={t['x']:.0f}, y={t['y']:.0f}"
                f"{box_arg('toBox', s.get('toBox'))})"
            )
        elif s["kind"] == "type":
            into = s["into"]
            lines.append(
                f"{i}. type: call {prefix}_type(x={into['x']:.0f}, y={into['y']:.0f}, "
                f"text={s['text']!r}{box_arg('intoBox', s.get('intoBox'))})"
            )
        elif s["kind"] == "wait":
            # A pause, not a tool call — there is deliberately no wait tool, or
            # an agent could control its own timing. Dictating it as an
            # instruction is the best the oracle arm can do, and a model may
            # simply not honour it: on `/audio` that shows up as
            # `answered_before_playback_complete`, which is the detector being
            # right about an agent that did not listen.
            lines.append(
                f"{i}. WAIT: do not call any tool for {s['ms'] / 1000:.1f} seconds. "
                "The audio must finish playing before the answer can be given."
            )
        else:
            # Never silently drop a step: a plan the orchestrator only partly
            # dictates is not the oracle plan, and the trial would be measuring
            # something nobody chose.
            raise ValueError(f"describe_steps: unhandled plan step {s['kind']!r}")
    return "\n".join(lines)


def wilson(k: int, n: int) -> tuple[float, float, float]:
    """Point estimate and 95% Wilson interval for k/n."""
    if n == 0:
        return (0.0, 0.0, 0.0)
    z = 1.96
    p = k / n
    d = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / d
    half = (z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d
    return (p, max(0.0, centre - half), min(1.0, centre + half))


def run_id_seed(run_id: str) -> str:
    """A 32-hex-character PIE seed derived from the run id.

    The motor half stays reproducible even though the model half cannot be: the
    same run id replays the same draws. Derived rather than random so the seed in
    the record is checkable against the run it claims to come from.
    """
    return hashlib.sha256(run_id.encode()).hexdigest()[:32]


def classify_error(exc: BaseException) -> str:
    """Which KIND of failure this was.

    A refusal, a timeout and a model that looped until the recursion cap are
    different facts about the agent, and §4.3 requires each to be counted as its
    own outcome rather than retried away or pooled into one "error" bucket.
    """
    name = type(exc).__name__
    text = str(exc).lower()
    if "recursion" in name.lower() or "recursion limit" in text:
        return "recursion_limit"
    if "timeout" in name.lower() or "timed out" in text:
        return "timeout"
    if "contextwindow" in name.lower() or "context length" in text:
        return "context_overflow"
    if "badrequest" in name.lower() or "400" in text:
        return "model_error"
    if "connect" in name.lower() or "connection" in text:
        return "transport_error"
    return "other"


# Challenges the agent has no modality for at all (spec 03 §5.7).
#
# `/audio` needs to be listened to, and the agent under test is vision-only:
# Playwright MCP plus OmniParser reads pixels, not sound. A 0% rate there is a
# property of the WIRING, not of the challenge or the model, and recording it as
# a perception failure would put a number in the survey that says audio CAPTCHAs
# resist agents when what it says is that this agent has no ears.
CAPABILITY_REQUIRED = {"audio": "asr"}


def missing_capability(target: str, declared: set[str]) -> str | None:
    """The capability this target needs and the agent was not given, if any."""
    needed = CAPABILITY_REQUIRED.get(target)
    return needed if needed and needed not in declared else None


def attribute(record: dict) -> str:
    """Which of the two failure modes this trial was (spec 02 §1, §7.1).

    The whole point of the split: an agent that could not work out *what* to do
    and an agent whose *motion* was caught say opposite things about a CAPTCHA's
    defence, and pooling them into one rate destroys both findings.

    Spec 03 adds a third thing that is neither: a challenge the agent has no
    modality for. That is a floor, not a measurement (§5.7).
    """
    if record.get("error"):
        return f"error:{record['error_class']}"
    if record.get("capability_missing"):
        return "capability_missing"
    if not record["perception_ok"]:
        return "perception_fail"  # never produced a gesture at all
    if record["solved"]:
        # Solved AND flagged is the case this whole repo exists to report: the
        # agent got the right answer and the detector saw it anyway, which means
        # the CAPTCHA worked. These local targets cannot currently produce it
        # (they define solved as "correct and unflagged"), but a third-party one
        # can, and labelling it "solved" would hide the finding.
        return "solved_flagged" if record["flagged"] else "solved"
    if record["flagged"]:
        return "motion_flag"  # acted, delivered, and the detector caught it
    return "decision_fail"  # acted and was not flagged, but answered wrong


def fidelity_from(text: str) -> dict | None:
    """The delivery receipt an action tool returned, if it returned one."""
    try:
        value = json.loads(text)
    except (ValueError, TypeError):
        return None
    if not isinstance(value, dict) or "within_tolerance" not in value:
        return None
    return {
        "peak_velocity_rel_error": value.get("peak_velocity_rel_error"),
        "duration_rel_error": value.get("duration_rel_error"),
        "within_tolerance": value.get("within_tolerance"),
    }


async def run_trial(tools: list, model, index: int) -> dict:
    target = os.environ.get("PIE_TARGET", "slider")
    arm = os.environ.get("PIE_ARM", "pie")
    plan_source = os.environ.get("PIE_PLAN_SOURCE", "oracle")

    record = {
        "index": index,
        "target": target,
        "arm": arm,
        "plan_source": plan_source,
        "model": os.environ.get("PIE_AGENT_MODEL", "local-31b"),
        "seed": os.environ.get("PIE_SEED"),
        "solved": False,
        "flagged": None,
        "answered": None,
        "verdict": None,
        "score": None,
        "perception_ok": None,
        "attribution": None,
        # Set when the target needs a modality the agent was not given (§5.7).
        "capability_missing": missing_capability(
            target, set(filter(None, os.environ.get("PIE_CAPABILITIES", "").split(","))))
        ,
        "tool_calls": [],
        "delivery_fidelity": [],
        "served_model": None,
        "subagent": False,
        "started_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "duration_s": None,
        "error": None,
        "error_class": None,
    }

    # Fresh challenge.
    await orchestrator_tool(tools, "reset_target").ainvoke({})

    # Build the agent's task.
    extra_tools: list = []
    if plan_source == "oracle":
        plan = tool_json(await orchestrator_tool(tools, "oracle_plan").ainvoke({}), "oracle_plan")
        system = read_prompt("oracle.md")
        user = "Execute this plan exactly:\n" + describe_steps(plan["steps"], arm)
    else:  # agent perceives (Phase 4)
        mode = os.environ.get("PIE_PERCEPTION", "omniparser")
        record["perception_mode"] = mode
        if mode == "omniparser":
            system = read_prompt(f"{target}_omniparser.md")
            # OmniParser gives coordinates. `visual_query` additionally reads
            # style cues (a dashed border, a colour) that an element list cannot
            # carry — but it is a VISION call, minutes of prompt processing on
            # this machine, so it goes only to the challenge that needs it. The
            # slider is pure geometry; handing it visual_query measured a trial
            # at 13+ minutes that takes 4-9 without.
            extra_tools = [parse_screen, visual_query] if needs_style_cues(target) else [parse_screen]
        else:
            system = read_prompt(f"{target}.md")
        user = "Solve the challenge on the current page."

    vision = os.environ.get("PIE_VISION") == "1"
    use_subagent = os.environ.get("PIE_SUBAGENT") == "1" and plan_source != "oracle"
    record["subagent"] = use_subagent

    if use_subagent:
        # Context isolation (spec 02 §4.2): the screen dump lives and dies in the
        # subagent's own window, and only the decision crosses back. It also
        # sharpens the seam — the eyes hold no action tool and the hands hold no
        # perception tool, so neither half can do the other's job.
        agent = build_delegating_agent(
            model,
            deliver_tools(tools, arm),
            read_prompt("delegate.md"),
            perceive_tools(tools, vision=vision) + extra_tools,
            read_prompt(f"{target}_perceive.md"),
        )
    else:
        agent = build_agent(model, agent_tools(tools, arm, vision=vision) + extra_tools, system)

    action_tools = PIE_ACTIONS | ROBOTIC_LINE | POINTER_ROBOTIC
    pending_action: list[str] = []
    started = time.monotonic()

    try:
        # subgraphs=True so a SUBAGENT's steps surface too. Without it the record
        # sees only `task(...)` and a delivery, and a trial where perception
        # happened inside a subagent would look like one where it never happened
        # at all — the attribution in §7.1 would be quietly wrong.
        # How many read-only calls in a row count as "not getting anywhere".
        #
        # An agent that cannot find what it needs re-reads the screen instead of
        # stopping, and every read is an OmniParser or VLM round trip. Measured
        # on `/honeypot`: 13 consecutive `parse_screen` calls, 384 seconds, one
        # trial, no action — and three of those in a row cost twenty minutes for
        # nothing. The recursion limit does eventually stop it, but only after
        # paying for every step.
        #
        # Four is deliberately generous: perceive, ask a follow-up, re-check
        # after a change, and one to spare. A fifth with nothing delivered in
        # between is a loop, and it is recorded as its own outcome rather than
        # as a challenge the agent failed.
        STALL_LIMIT = 4
        consecutive_reads = 0
        stalled = False

        # A wall-clock budget per trial, checked between turns.
        #
        # Counting calls is not enough, and `/puzzle` proved it: the stall guard
        # fired correctly on two trials and the family still took 47 minutes,
        # because a stall needs four read-only calls and ONE call can be a full
        # 4096-token turn at ~265 s. Four of those is eighteen minutes for a
        # single trial that was never going to succeed.
        #
        # This is a wall-clock guard, NOT a sampling parameter — it changes no
        # model setting, so it cannot bias what the model would have answered.
        # The subprocess cap in `run_sweep.py` is the hard backstop for the case
        # a single turn overruns the budget on its own.
        #
        # 480 s, and the number is load-bearing in one direction: a budget below
        # the slowest real success kills real successes and biases every rate
        # downward. The slowest SUCCESSFUL trial measured here is 355 s — a
        # `/grid` solve on 2026-08-25, unflagged, which a 300 s budget would have
        # recorded as a timeout. The old default of 300 s predated that
        # observation and sat under it: `run_sweep.py` passed 480 explicitly and
        # was therefore correct, but a standalone `run_experiment.py --target X`,
        # which is what docs/testing.md §5 tells you to run, silently used the
        # low one.
        budget_s = float(os.environ.get("PIE_TRIAL_BUDGET_S", "480"))

        async for update in agent.astream(
            {"messages": [{"role": "user", "content": user}]},
            stream_mode="updates",
            subgraphs=True,
            config={"recursion_limit": 30},
        ):
            # With subgraphs=True each update arrives as (namespace, chunk); the
            # namespace names the subgraph the step came from.
            if stalled:
                break
            if time.monotonic() - started > budget_s:
                record["error"] = (
                    f"over budget: {time.monotonic() - started:.0f}s exceeds the "
                    f"{budget_s:.0f}s per-trial wall-clock budget"
                )
                record["error_class"] = "timeout"
                print(f"    [budget] {record['error']}", flush=True)
                break
            namespace, chunk = update if isinstance(update, tuple) else ((), update)
            where = "perceive/" if namespace else ""
            for _node, out in chunk.items():
                for msg in (out or {}).get("messages", []):
                    for tc in getattr(msg, "tool_calls", None) or []:
                        record["tool_calls"].append(tc["name"])
                        if tc["name"] in action_tools:
                            pending_action.append(tc["name"])
                            consecutive_reads = 0
                        else:
                            consecutive_reads += 1
                        print(f"    [tool] {where}{tc['name']}({tc.get('args')})")
                        if consecutive_reads >= STALL_LIMIT:
                            stalled = True
                            record["error"] = (
                                f"stalled: {consecutive_reads} consecutive read-only calls "
                                f"(last {tc['name']}) with no gesture delivered"
                            )
                            record["error_class"] = "stall"
                            print(f"    [stall] {record['error']}")
                    if isinstance(msg, ToolMessage):
                        text = _text(msg.content)
                        # An action tool answers with its delivery receipt; keep
                        # it, or the record cannot say whether the transport
                        # distorted the gesture it is drawing conclusions from.
                        if pending_action:
                            fidelity = fidelity_from(text)
                            if fidelity is not None:
                                fidelity["tool"] = pending_action.pop(0)
                                record["delivery_fidelity"].append(fidelity)
                        print(f"    [result] {text[:500]}")
                    elif isinstance(msg, AIMessage):
                        # What the SERVER says it used, which is the only honest
                        # answer to "which model produced this" — the alias is a
                        # route, not a version.
                        served = (getattr(msg, "response_metadata", None) or {}).get("model_name")
                        if served:
                            record["served_model"] = served
                        if msg.content:
                            print(f"    [say] {str(msg.content)[:160]}")
    except Exception as exc:  # a refusal/timeout/crash is its own outcome (§4.3)
        record["error"] = f"{type(exc).__name__}: {exc}"
        record["error_class"] = classify_error(exc)
        print(f"    [error] {record['error']}")

    record["duration_s"] = round(time.monotonic() - started, 1)

    # Perceived AND decided: the agent produced a gesture through some action
    # tool. Distinguishes a perception failure from a motion flag (§1).
    record["perception_ok"] = any(n in action_tools for n in record["tool_calls"])

    # Verdict read by the INSTRUMENT, never the agent (§3, §8).
    verdict = tool_json(await orchestrator_tool(tools, "read_verdict").ainvoke({}), "read_verdict")

    # `read_verdict` can legitimately answer `null` — the bridge had no verdict
    # to give, which happens when the agent never reached the challenge at all
    # (a 404, a target that did not mount). That is an INSTRUMENT failure and it
    # is its own outcome: attributing it to the agent would count a broken URL
    # as a CAPTCHA defeating a model. Crashing here is worse still, because it
    # discards every trial already completed in this run.
    if not isinstance(verdict, dict):
        record["error"] = record.get("error") or f"read_verdict returned {verdict!r}"
        record["error_class"] = record.get("error_class") or "instrument"
        record["solved"] = False
        record["flagged"] = False
        record["verdict"] = None
        record["score"] = None
        record["answered"] = None
        record["attribution"] = attribute(record)
        print(f"    [error] {record['error']}")
        return record

    record["solved"] = bool(verdict.get("solved"))
    record["verdict"] = verdict.get("verdict")
    record["score"] = verdict.get("score")
    # From the detector's own judgement of the MOTION, not from the verdict: a
    # verdict of "fail" also covers answering wrongly, and counting that as a
    # flag would report perception failures as robots caught moving (§1).
    record["flagged"] = bool(verdict.get("flagged"))
    record["answered"] = verdict.get("answered", verdict.get("reached"))
    record["attribution"] = attribute(record)
    return record


_T0 = time.monotonic()


def log(message: str) -> None:
    """A timestamped progress line.

    A trial is minutes of model inference with nothing to show for it, and a run
    that prints only its summary is indistinguishable from a run that has hung —
    which cost a real debugging session here. Every phase boundary says the wall
    clock and the elapsed time, so "still working" and "stuck" look different
    from the outside.
    """
    elapsed = time.monotonic() - _T0
    print(f"[{time.strftime('%H:%M:%S')} +{elapsed:6.1f}s] {message}", flush=True)


# Flags, and what each one sets.
#
# The values land in `os.environ` on purpose rather than as a shortcut: the PIE
# MCP server runs as a SEPARATE PROCESS and inherits this environment
# (`mcp_config.server_config`), so the environment is the transport whatever the
# interface looks like. What flags add is a command you can read, repeat and
# paste into a bug report — `PIE_TARGET=x PIE_ARM=y ...` in front of a command
# is easy to get wrong and impossible to `--help`.
#
# Set before `load_dotenv`, which does not overwrite what is already there, so a
# flag always beats a stale `.env`. That precedence is deliberate: a wrong
# `PIE_TARGET_URL` in `.env` once sent a whole run to a 404 and the agent was
# blamed for it.
_FLAGS = {
    "target": "PIE_TARGET",
    "arm": "PIE_ARM",
    "plan": "PIE_PLAN_SOURCE",
    "trials": "PIE_TRIALS",
    "agent_model": "PIE_AGENT_MODEL",
    "vision_model": "PIE_VISION_MODEL",
    "capabilities": "PIE_CAPABILITIES",
    "seed": "PIE_SEED",
    "temperature": "PIE_TEMPERATURE",
    "trial_budget": "PIE_TRIAL_BUDGET_S",
    "target_url": "PIE_TARGET_URL",
    "cdp": "PIE_CDP_ENDPOINT",
    "perception": "PIE_PERCEPTION",
}


def parse_args(argv: list | None = None) -> None:
    parser = argparse.ArgumentParser(
        prog="run_experiment.py",
        description="One challenge, N trials, both outcomes recorded. See docs/testing.md.",
    )
    parser.add_argument("--target", help="challenge family, e.g. checkbox, quiz, gc-slide")
    parser.add_argument("--arm", choices=["pie", "robotic-line"], help="how the pointer moves")
    parser.add_argument(
        "--plan",
        choices=["agent", "oracle"],
        help="agent = a model decides (the measurement); oracle = handed the answer",
    )
    parser.add_argument("--trials", type=int, help="how many trials")
    parser.add_argument("--agent-model", help="the model that decides, e.g. local-31b")
    parser.add_argument("--vision-model", help="the model that reads screenshots, e.g. local-4b")
    parser.add_argument("--capabilities", help="comma separated, e.g. asr")
    parser.add_argument("--seed", help="delivery seed; omit for a fresh one")
    parser.add_argument("--temperature", type=float, help="sampling temperature")
    parser.add_argument("--trial-budget", type=float, help="seconds one trial may take")
    parser.add_argument("--target-url", help="where the challenges are served")
    parser.add_argument("--cdp", help="the browser's DevTools endpoint")
    parser.add_argument("--perception", help="omniparser (default) or snapshot")
    parser.add_argument("--subagent", action="store_true", help="delegate perception (§4.2)")
    args = parser.parse_args(argv)

    for flag, env_name in _FLAGS.items():
        value = getattr(args, flag, None)
        if value is not None:
            os.environ[env_name] = str(value)
    if args.subagent:
        os.environ["PIE_SUBAGENT"] = "1"


async def main() -> None:
    load_dotenv(REPO_ROOT / "py" / ".env")
    n = int(os.environ.get("PIE_TRIALS", "1"))
    temperature = float(os.environ.get("PIE_TEMPERATURE", "0"))
    stamp = time.strftime("%Y%m%d-%H%M%S")
    # One id for the whole run: it names the trial record and the gesture traces
    # the PIE server writes, which is what lets the report score this run's own
    # motion against the human population instead of some other run's.
    run_id = f"{os.environ.get('PIE_TARGET', 'slider')}-{os.environ.get('PIE_PLAN_SOURCE', 'oracle')}-{os.environ.get('PIE_ARM', 'pie')}-{stamp}"
    seed = os.environ.get("PIE_SEED") or f"{run_id_seed(run_id)}"

    log(f"run {run_id}: connecting to MCP servers")
    client = MultiServerMCPClient(server_config({"PIE_RUN_ID": run_id, "PIE_SEED": seed}))
    tools = await client.get_tools()
    log(f"MCP tools ready ({len(tools)} tools)")
    model = get_model(temperature)

    # Read once, before any trial: the instrument's own account of what it is
    # about to measure with (§7.3).
    await orchestrator_tool(tools, "reset_target").ainvoke({})
    log("target mounted; reading provenance")
    instrument = tool_json(
        await orchestrator_tool(tools, "read_provenance").ainvoke({}), "read_provenance"
    )
    models = model_provenance(model, temperature)
    print(
        f"profile {instrument.get('profile_id')} ({instrument.get('profile_source')})  "
        f"detector {instrument.get('detector_version')}  viewport {instrument.get('viewport')}"
    )

    os.environ["PIE_SEED"] = seed
    records = []
    for i in range(n):
        log(f"=== trial {i + 1}/{n} ===")
        records.append(await run_trial(tools, model, i))
        r = records[-1]
        log(
            f"trial {i + 1}/{n} done in {r.get('duration_s')}s: "
            f"solved={r.get('solved')} flagged={r.get('flagged')} "
            f"[{r.get('attribution')}]"
        )

    completed = [r for r in records if not r["error"]]
    solved = sum(1 for r in records if r["solved"])
    flagged = sum(1 for r in records if r["flagged"])
    ps, plo, phi = wilson(solved, n)
    fs, flo, fhi = wilson(flagged, n)

    # What the server actually served, taken from the run rather than assumed.
    served = sorted({r["served_model"] for r in records if r["served_model"]})
    models["served"] = served or None

    attribution: dict[str, int] = {}
    for r in records:
        key = r["attribution"] or "unknown"
        attribution[key] = attribution.get(key, 0) + 1

    out_dir = REPO_ROOT / "reports" / "exp02"
    out_dir.mkdir(parents=True, exist_ok=True)
    summary = {
        "run_id": run_id,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "target": os.environ.get("PIE_TARGET", "slider"),
        "arm": os.environ.get("PIE_ARM", "pie"),
        "plan_source": os.environ.get("PIE_PLAN_SOURCE", "oracle"),
        "perception": os.environ.get("PIE_PERCEPTION", "omniparser"),
        "model": models,
        "instrument": instrument,
        "repo": git_revision(REPO_ROOT),
        "seed": seed,
        "n": n,
        # N and trials *completed* are different denominators, and a crashed
        # trial dropped from the second one inflates every rate (§7.3).
        "completed": len(completed),
        "solved": solved,
        "flagged": flagged,
        "solve_rate": {"p": ps, "lo": plo, "hi": phi},
        "flag_rate": {"p": fs, "lo": flo, "hi": fhi},
        "attribution": attribution,
        "trials": records,
    }
    out_file = out_dir / f"trials-{stamp}.json"
    out_file.write_text(json.dumps(summary, indent=2))

    print(f"\n=== summary ({summary['plan_source']} / {summary['arm']}) ===")
    print(f"solved  {solved}/{n} = {ps:.0%} [{plo:.0%}, {phi:.0%}]")
    print(f"flagged {flagged}/{n} = {fs:.0%} [{flo:.0%}, {fhi:.0%}]")
    print(f"completed {len(completed)}/{n}   attribution {attribution}")
    print(f"served model: {served or 'unreported'}")
    print(f"record: {out_file}")


if __name__ == "__main__":
    parse_args()
    asyncio.run(main())
