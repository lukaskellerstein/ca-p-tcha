"""Per-arm tool lists (spec 02 §5.3).

The seam is enforced by WHICH tools reach the model, not by the prompt. Each arm
gets exactly the tools it is allowed; the wrong server's action tools, the raw
JS eval, and the verdict tools are simply absent from the agent's list.
"""

# The agent's eyes, in both arms. browser_snapshot includes element boxes
# ([box=x,y,w,h] in viewport CSS pixels), which is how the agent gets
# coordinates for a DOM challenge — no vision model required.
PERCEPTION = {
    "browser_navigate",
    "browser_navigate_back",
    "browser_snapshot",
    "browser_find",
    "browser_wait_for",
    "browser_console_messages",
    "browser_network_requests",
    "browser_tabs",
    "browser_resize",
}

# Vision (screenshots). Withheld by default: passing an image back to the local
# model through LiteLLM -> LMStudio returns a 400 ("content field must be a
# string or an array of objects"). Enable with PIE_VISION=1 once a vision path
# works (e.g. OmniParser grounding). A DOM challenge does not need it.
VISION = {"browser_take_screenshot"}

# Playwright's own keyboard actions — instant, identical, no dwell or flight
# structure at all.
#
# Since spec 03 §4.1 these are the negative control for typing rather than a
# neutral utility: PIE owns keystroke timing too, so a text challenge delivered
# with `browser_type` is measuring `fill()` and will be flagged by construction.
# They stay in the ROBOTIC arm's list and are withheld from the PIE arm, exactly
# as `browser_click` is.
KEYBOARD_ROBOTIC = {"browser_type", "browser_press_key", "browser_fill_form", "browser_select_option"}

# The three delivery arms (spec 02 §5.2), each a set of the action tools the
# agent is given. Same coordinate interface for pie and robotic-line; the
# Playwright arm is ref-based instead.
# human motion and human typing — the measurement (spec 03 §4.1, §4.2)
PIE_ACTIONS = {"pie_click", "pie_drag", "pie_move", "pie_type", "pie_rotate"}
# straight line and fixed-interval typing — the negative control
ROBOTIC_LINE = {
    "robotic_click",
    "robotic_drag",
    "robotic_move",
    "robotic_type",
    "robotic_rotate",
}
POINTER_ROBOTIC = {"browser_click", "browser_drag", "browser_hover"}  # Playwright's own, ref-based

ARM_ACTIONS = {
    "pie": PIE_ACTIONS,
    "robotic-line": ROBOTIC_LINE,
    "robotic-pw": POINTER_ROBOTIC,
}

# Never handed to the agent (spec 02 §5.1, §9): the verdict tools would let it
# self-report, and a raw JS eval could read window.__pie_target itself.
NEVER = {
    "read_verdict",
    "read_score",
    "oracle_plan",
    "reset_target",
    "read_provenance",
    "browser_evaluate",
    "browser_run_code_unsafe",
    "browser_file_upload",
}


def _name(tool) -> str:
    return getattr(tool, "name", "")


def agent_tools(all_tools: list, arm: str, vision: bool = False) -> list:
    """The tools the agent is given for `arm` (pie | robotic-line | robotic-pw)."""
    action = ARM_ACTIONS.get(arm, PIE_ACTIONS)
    # Playwright's keyboard goes ONLY to the arm that has no typing tool of its
    # own. Handing it to the PIE arm would let a text trial deliver its answer
    # with an instant `fill()` while the record says `pie` — the same
    # mislabelling §5.3 removes for the pointer, applied to the keyboard.
    keyboard = KEYBOARD_ROBOTIC if arm == "robotic-pw" else set()
    allowed = PERCEPTION | keyboard | action | (VISION if vision else set())
    return [t for t in all_tools if _name(t) in allowed and _name(t) not in NEVER]


def perceive_tools(all_tools: list, vision: bool = False) -> list:
    """Eyes only — what the `perceive` subagent may hold (spec 02 §4.2).

    Deliberately excludes every action tool. The subagent's whole job is to look
    and report a coordinate; giving it a way to act would let perception and
    delivery happen in one context and put the seam back where the spec took it
    out.
    """
    allowed = (PERCEPTION | (VISION if vision else set())) - NEVER
    return [t for t in all_tools if _name(t) in allowed]


def deliver_tools(all_tools: list, arm: str) -> list:
    """Hands only — what the orchestrating agent holds when a subagent perceives.

    The mirror of `perceive_tools`: no snapshot, no screenshot, no OmniParser. It
    receives a decision from the subagent and delivers it, so the noisy element
    dump never enters its context at all — which is the point of the split.
    """
    return [
        t
        for t in all_tools
        # The Playwright arm has no coordinate typing tool of its own, so it
        # keeps Playwright's keyboard; the PIE and robotic arms each carry their
        # own `*_type`, and handing them `browser_type` as well would let a
        # trial silently deliver text through the wrong arm.
        if (
            _name(t) in (ARM_ACTIONS.get(arm, PIE_ACTIONS) | (KEYBOARD_ROBOTIC if arm == "robotic-pw" else set()))
            and _name(t) not in NEVER
        )
    ]


def orchestrator_tool(all_tools: list, name: str):
    """One of the orchestrator-only tools (reset_target, oracle_plan, read_*)."""
    for t in all_tools:
        if _name(t) == name:
            return t
    raise KeyError(f"MCP tool {name!r} not found; available: {sorted(_name(t) for t in all_tools)}")
