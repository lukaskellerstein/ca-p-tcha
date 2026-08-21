"""Which tools reach which agent (spec 02 §5.3, §4.2).

The seam is enforced by the tool lists, not by the prompts, so these are the
assertions that keep it real: an agent that cannot read the verdict cannot
self-report a solve, an agent given one arm cannot deliver through the other, and
— once perception is delegated — the eyes cannot act and the hands cannot look.
"""

from tools import agent_tools, deliver_tools, orchestrator_tool, perceive_tools


class FakeTool:
    def __init__(self, name: str):
        self.name = name


ALL = [
    FakeTool(n)
    for n in [
        "browser_snapshot",
        "browser_find",
        "browser_take_screenshot",
        "browser_evaluate",
        "browser_run_code_unsafe",
        "browser_click",
        "browser_drag",
        "browser_type",
        "pie_click",
        "pie_drag",
        "pie_move",
        "robotic_click",
        "robotic_drag",
        "robotic_move",
        "read_verdict",
        "read_score",
        "oracle_plan",
        "reset_target",
    ]
]


def names(tools) -> set:
    return {t.name for t in tools}


class TestWithheldFromEveryAgent:
    def test_the_verdict_tools_never_reach_the_model(self):
        # A self-reported "I did it" would inflate the solve rate (§3, §5.1).
        for got in (
            agent_tools(ALL, "pie"),
            perceive_tools(ALL),
            deliver_tools(ALL, "pie"),
        ):
            assert not ({"read_verdict", "read_score"} & names(got))

    def test_raw_js_eval_never_reaches_the_model(self):
        # browser_evaluate could read window.__pie_target and bypass the seam.
        for got in (agent_tools(ALL, "pie"), perceive_tools(ALL), deliver_tools(ALL, "pie")):
            assert not ({"browser_evaluate", "browser_run_code_unsafe"} & names(got))

    def test_the_oracle_plan_is_never_handed_to_the_agent(self):
        # It is the correct answer; an agent holding it is not perceiving.
        assert "oracle_plan" not in names(agent_tools(ALL, "pie"))
        assert "oracle_plan" not in names(perceive_tools(ALL))


class TestArmIsolation:
    def test_the_pie_arm_cannot_deliver_robotically(self):
        got = names(agent_tools(ALL, "pie"))
        assert {"pie_click", "pie_drag"} <= got
        assert not ({"robotic_click", "robotic_drag", "browser_click"} & got)

    def test_the_control_arm_cannot_deliver_human_motion(self):
        # A mislabelled trial has to be impossible, not merely discouraged (§5.3).
        got = names(agent_tools(ALL, "robotic-line"))
        assert {"robotic_click", "robotic_drag"} <= got
        assert not ({"pie_click", "pie_drag"} & got)

    def test_vision_is_off_unless_asked_for(self):
        assert "browser_take_screenshot" not in names(agent_tools(ALL, "pie"))
        assert "browser_take_screenshot" in names(agent_tools(ALL, "pie", vision=True))


class TestDelegatedPerception:
    def test_the_eyes_hold_no_action_tool(self):
        got = names(perceive_tools(ALL))
        assert "browser_snapshot" in got
        # If the subagent could act, perception and delivery would happen in one
        # context and the split would buy nothing (§4.2).
        assert not ({"pie_click", "pie_drag", "robotic_drag", "browser_click"} & got)

    def test_the_hands_hold_no_perception_tool(self):
        got = names(deliver_tools(ALL, "pie"))
        assert {"pie_click", "pie_drag"} <= got
        assert not ({"browser_snapshot", "browser_find", "browser_take_screenshot"} & got)

    def test_the_two_halves_do_not_overlap(self):
        assert not (names(perceive_tools(ALL)) & names(deliver_tools(ALL, "pie")))


class TestOrchestratorTools:
    def test_finds_a_withheld_tool_for_the_orchestrator(self):
        assert orchestrator_tool(ALL, "read_verdict").name == "read_verdict"

    def test_a_missing_tool_fails_loudly_and_says_what_was_available(self):
        try:
            orchestrator_tool(ALL, "no_such_tool")
        except KeyError as exc:
            assert "read_verdict" in str(exc)
        else:
            raise AssertionError("expected a KeyError naming the available tools")
