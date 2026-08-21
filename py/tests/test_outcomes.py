"""How a trial is scored and classified (spec 02 §1, §4.3, §7.1).

This is the arithmetic a thesis would quote, so it is asserted rather than eyed:
the two failure modes stay apart, a refusal is counted as its own outcome, and a
rate always arrives with an interval.
"""

import math

from run_experiment import attribute, classify_error, describe_steps, fidelity_from, wilson


def record(**over) -> dict:
    base = {
        "solved": False,
        "flagged": False,
        "perception_ok": True,
        "error": None,
        "error_class": None,
    }
    base.update(over)
    return base


class TestAttribution:
    def test_solved_and_unflagged_is_a_solve(self):
        assert attribute(record(solved=True, flagged=False)) == "solved"

    def test_acting_and_being_caught_is_a_motion_flag(self):
        assert attribute(record(solved=False, flagged=True)) == "motion_flag"

    def test_never_acting_is_a_perception_failure_not_a_flag(self):
        # The agent that could not work out what to do must never be counted as
        # a robot that got caught moving — they are opposite findings (§1).
        assert attribute(record(perception_ok=False)) == "perception_fail"

    def test_acting_but_answering_wrong_is_neither(self):
        # Delivered fine, was not flagged, still wrong: a decision failure, and
        # folding it into either of the other two would misreport the defence.
        assert attribute(record(solved=False, flagged=False, perception_ok=True)) == "decision_fail"

    def test_an_error_keeps_its_own_class(self):
        got = attribute(record(error="APITimeoutError: x", error_class="timeout"))
        assert got == "error:timeout"

    def test_solved_and_flagged_is_reported_as_its_own_case(self):
        # Solved AND flagged means the CAPTCHA worked — the most informative
        # outcome there is. Filing it under plain "solved" would hide it.
        rec = record(solved=True, flagged=True)
        assert attribute(rec) == "solved_flagged"
        assert rec["flagged"] is True


class TestErrorClassification:
    def test_recursion_limit(self):
        class GraphRecursionError(Exception):
            pass

        assert classify_error(GraphRecursionError("Recursion limit of 30 reached")) == "recursion_limit"

    def test_timeout(self):
        class APITimeoutError(Exception):
            pass

        assert classify_error(APITimeoutError("request timed out")) == "timeout"

    def test_bad_request_from_the_model(self):
        class OpenAIInvalidRequestError(Exception):
            pass

        assert classify_error(OpenAIInvalidRequestError("Error code: 400 - bad content")) == "model_error"

    def test_anything_else_is_named_other_not_swallowed(self):
        assert classify_error(ValueError("something new")) == "other"


class TestWilson:
    def test_interval_brackets_the_estimate(self):
        p, lo, hi = wilson(8, 10)
        assert lo < p < hi

    def test_small_n_gives_a_wide_interval(self):
        # 30 trials at 50% is about +/-18 points (§7.2); a narrower claim at this
        # N would be the failure this check exists to prevent.
        _, lo, hi = wilson(15, 30)
        assert (hi - lo) / 2 > 0.15

    def test_a_clean_sweep_is_not_reported_as_certainty(self):
        p, lo, hi = wilson(5, 5)
        assert math.isclose(p, 1.0)
        assert lo < 1.0  # 5/5 is not "100%, no doubt"

    def test_zero_trials_does_not_divide_by_zero(self):
        assert wilson(0, 0) == (0.0, 0.0, 0.0)


class TestOraclePlanDictation:
    def test_names_the_tools_of_the_arm_it_is_dictating_to(self):
        steps = [{"kind": "drag", "from": {"x": 1, "y": 2}, "to": {"x": 3, "y": 4}}]
        assert "pie_drag" in describe_steps(steps, "pie")
        # The robotic arm holds robotic_* tools; dictating pie_* to it would ask
        # for a tool it does not have and lose the trial to a harness mistake.
        assert "robotic_drag" in describe_steps(steps, "robotic-line")

    def test_refuses_an_arm_that_cannot_take_coordinates(self):
        steps = [{"kind": "click", "at": {"x": 1, "y": 2}}]
        try:
            describe_steps(steps, "robotic-pw")
        except ValueError as exc:
            assert "coordinate" in str(exc)
        else:
            raise AssertionError("expected a refusal for a ref-based arm")

    def test_passes_the_element_box_through(self):
        steps = [{"kind": "click", "at": {"x": 10, "y": 20}, "hitBox": {"x": 1, "y": 2, "w": 3, "h": 4}}]
        out = describe_steps(steps, "pie")
        # Without the box the pointer hits the exact centre every time, which is
        # itself a tell (spec 01 §10) and would differ from the agent arm.
        assert "hitBox" in out


class TestFidelityCapture:
    def test_reads_a_delivery_receipt(self):
        got = fidelity_from('{"peak_velocity_rel_error": 0.004, "within_tolerance": true}')
        assert got is not None and got["within_tolerance"] is True

    def test_ignores_a_tool_result_that_is_not_a_receipt(self):
        assert fidelity_from('{"verdict": "pass"}') is None
        assert fidelity_from("DONE") is None
