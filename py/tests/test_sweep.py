"""The sweep's family selection and its two wall-clock ceilings.

Both are pure arithmetic over flags, and both decide how an hours-long run
behaves. A wrong cap does not fail fast — it either kills healthy trials, which
biases every rate downward, or it does not fire at all and the run has no
ceiling but the clock. Neither shows up until the run is already expensive, so
they are tested here rather than discovered there.
"""

import run_sweep


class TestResolveFamilies:
    def test_all_is_every_family(self):
        assert run_sweep.resolve_families("all") == run_sweep.ALL_FAMILIES

    def test_ours_excludes_the_ones_we_did_not_write(self):
        ours = run_sweep.resolve_families("ours")
        assert "slider" in ours
        assert "cap" not in ours
        assert not any(f.startswith("gc-") for f in ours)

    def test_thirdparty_is_the_complement_of_ours(self):
        ours = set(run_sweep.resolve_families("ours"))
        third = set(run_sweep.resolve_families("thirdparty"))
        assert ours | third == set(run_sweep.ALL_FAMILIES)
        assert not ours & third

    def test_an_explicit_list_keeps_the_order_given(self):
        assert run_sweep.resolve_families("quiz,slider") == ["quiz", "slider"]

    def test_an_unknown_name_is_refused_rather_than_skipped(self):
        # Silently dropping it would run a smaller sweep than asked for, and the
        # dashboard would look complete.
        try:
            run_sweep.resolve_families("quiz,nosuchfamily")
        except SystemExit as exc:
            assert "nosuchfamily" in str(exc)
        else:
            raise AssertionError("an unknown family must raise")


class TestResolveCaps:
    def test_family_cap_derives_from_the_trial_budget(self):
        # One extra trial of slack for startup and navigation.
        family, _ = run_sweep.resolve_caps(480.0, 2, 0.0, 0.0)
        assert family == 480.0 * 3

    def test_an_explicit_family_cap_is_minutes_and_wins(self):
        family, _ = run_sweep.resolve_caps(480.0, 2, 10.0, 0.0)
        assert family == 600.0

    def test_no_sweep_budget_means_no_sweep_ceiling(self):
        # The default must not change what every existing invocation does.
        _, sweep = run_sweep.resolve_caps(480.0, 3, 0.0, 0.0)
        assert sweep == float("inf")

    def test_sweep_budget_is_minutes(self):
        _, sweep = run_sweep.resolve_caps(480.0, 3, 0.0, 180.0)
        assert sweep == 10_800.0

    def test_the_documented_default_worst_case(self):
        # 16 families x 3 trials at the defaults is the 8.5 hours that motivated
        # --sweep-budget. If this number moves, docs/testing.md is now wrong.
        family, sweep = run_sweep.resolve_caps(480.0, 3, 0.0, 0.0)
        assert sweep == float("inf")
        assert len(run_sweep.ALL_FAMILIES) * family / 3600 == 8.533333333333333


class TestSweepBudgetStopsStartingWork:
    """The rule the loop applies: start a family only if its cap still fits.

    Checked BEFORE a family starts and never mid-family, because a challenge
    killed halfway writes a partial record that reads like a result.
    """

    @staticmethod
    def would_start(spent_s: float, cap_s: float, sweep_cap_s: float) -> bool:
        return not (spent_s + cap_s > sweep_cap_s)

    def test_starts_while_the_whole_cap_still_fits(self):
        assert self.would_start(spent_s=100 * 60, cap_s=24 * 60, sweep_cap_s=180 * 60)

    def test_refuses_when_only_part_of_the_cap_fits(self):
        # 170m spent, a 24m cap and a 180m budget: it would overrun by 14m.
        assert not self.would_start(spent_s=170 * 60, cap_s=24 * 60, sweep_cap_s=180 * 60)

    def test_no_budget_always_starts(self):
        assert self.would_start(spent_s=10_000 * 60, cap_s=24 * 60, sweep_cap_s=float("inf"))
