"""Coverage sweeps in the committed ledger (spec 04 §3, §8.6).

A sweep runs an **oracle** plan, so its `solved` column is a delivery ceiling
and not an agent solve rate. That distinction is the entire risk of recording
these rows at all: `1.00 solved` against eleven families is the most quotable
wrong number this project could produce, and it would be quoted in good faith.

So these assertions are mostly about the labels being *mechanical* — derived
from the row rather than from whoever remembered to write a note.
"""

import json
import sqlite3

from ledger import (
    connect,
    coverage_cell_is_void,
    coverage_run_id,
    export_csv,
    insert,
    row_from_coverage_cell,
    warnings_for,
)

SWEEP = {
    "generated_at": "2026-08-23T21:26:37.896Z",
    "difficulty": "standard",
    "trials": 30,
    "viewport": {"width": 1280, "height": 1000},
    "profile": {"id": "ref-synthetic-0001", "source": "synthetic-fixture"},
}

OPERATING_POINT = {
    "family": "slider",
    "detector_version": "slider-1",
    "challenge_version": "slider-1",
    "reference": {
        "arm": "stand-in",
        "profile_id": "ref-synthetic-0001",
        "source": "synthetic-fixture",
        "generator": "core/capture/synthetic-human.ts",
    },
    "primary_fpr": 0.05,
    "rungs": {"standard": {"n": 200, "fpr_floor": 0.0, "cut_at_fpr": {"0.05": 0.0231}}},
}


def cell(k_answered=30, n=30, k_flag=0, **over) -> dict:
    base = {
        "answered": {"k": k_answered, "n": n, "p": k_answered / n, "lo": 0.88, "hi": 1.0},
        "flagged_calibrated": {"k": k_flag, "n": n, "p": k_flag / n, "lo": 0.0, "hi": 0.11},
        "flagged_legacy": {"k": k_flag, "n": n, "p": k_flag / n},
        "has_owned_detector": True,
        "flag_is_degenerate": False,
        "answer_is_degenerate": False,
        "errors": 0,
        "calibrated_unjudged": 0,
        "median_score": 0.02,
    }
    base.update(over)
    return base


def family_row(**over) -> dict:
    base = {
        "family": "slider",
        "difficulty": "standard",
        "detector_version": "slider-1",
        "pie": cell(k_flag=0),
        "robotic-line": cell(k_flag=30),
    }
    base.update(over)
    return base


def make_row(arm="pie", row=None, op=OPERATING_POINT, **over) -> dict:
    return row_from_coverage_cell(
        SWEEP,
        row or family_row(),
        arm,
        operating_point=op,
        thirdparty_version=over.pop("thirdparty_version", None),
        repo={"commit": "abc1234", "dirty": True, "branch": "lukas/04-challenge-fidelity"},
        recorded_at="2026-08-24T00:00:00",
        **over,
    )


class TestTheCeilingCannotBeMistakenForASolveRate:
    def test_plan_source_is_oracle(self):
        assert make_row()["plan_source"] == "oracle"

    def test_warning_says_delivery_ceiling_every_time(self):
        warnings = " ".join(warnings_for(make_row()))
        assert "DELIVERY CEILING" in warnings
        assert "never be quoted as an agent solve rate" in warnings

    def test_the_warning_does_not_depend_on_a_note(self):
        # A note is optional and human-written; the caveat is neither.
        assert any("DELIVERY CEILING" in w for w in warnings_for(make_row(note=None)))

    def test_no_model_is_null_not_zero(self):
        row = make_row()
        # temperature 0.0 would read as "sampled deterministically" rather than
        # "nothing sampled anything" — a difference a reader cannot recover.
        assert row["model_alias"] is None
        assert row["temperature"] is None
        assert any("no model was in the loop" in w for w in warnings_for(row))


class TestVoid:
    def test_control_escaping_the_calibrated_cut_voids_the_family(self):
        row = family_row(**{"robotic-line": cell(k_flag=29)})
        assert coverage_cell_is_void(row)

    def test_a_void_family_labels_both_arms(self):
        # The pie row is equally undefendable, so it carries the label too.
        row = family_row(**{"robotic-line": cell(k_flag=29)})
        for arm in ("pie", "robotic-line"):
            assert json.loads(make_row(arm=arm, row=row)["extra"])["void"]
            assert any("VOID" in w for w in warnings_for(make_row(arm=arm, row=row)))

    def test_proof_of_work_is_exempt(self):
        # On Cap the control escaping is the expected result, not a broken
        # detector — flagging it void would bury a real finding under a false one.
        row = family_row(**{"robotic-line": cell(k_flag=0, flag_is_degenerate=True)})
        assert not coverage_cell_is_void(row)

    def test_third_party_is_exempt(self):
        row = family_row(**{"robotic-line": cell(k_flag=0, has_owned_detector=False)})
        assert not coverage_cell_is_void(row)

    def test_a_control_flagged_every_trial_is_not_void(self):
        assert not coverage_cell_is_void(family_row())


class TestThirdPartyRowsSayWhatTheyJudged:
    def test_answer_only_detectors_are_labelled(self):
        row = make_row(row=family_row(family="gc-slide", pie=cell(has_owned_detector=False)))
        assert json.loads(row["extra"])["verdict_source"] == "third-party-local"
        assert any("ANSWER alone" in w for w in warnings_for(row))


class TestProvenance:
    def test_the_cut_and_the_population_behind_it_are_recorded(self):
        extra = json.loads(make_row()["extra"])
        # A rate is meaningless without the cut that produced it (§8.6).
        assert extra["fpr_target"] == 0.05
        assert extra["cut"] == 0.0231
        assert extra["reference_profile_id"] == "ref-synthetic-0001"
        assert extra["reference_source"] == "synthetic-fixture"
        assert extra["reference_n"] == 200
        assert extra["challenge_version"] == "slider-1"

    def test_the_seed_is_a_reproducible_recipe(self):
        # A sweep varies the instance per trial by design, so one hex string
        # would be a lie; the recipe regenerates every trial exactly.
        seed = make_row()["seed"]
        assert "instance-slider" in seed and "i=0..29" in seed

    def test_run_ids_do_not_collide_across_similar_families(self):
        assert coverage_run_id(SWEEP, "slider", "pie") != coverage_run_id(SWEEP, "gc-slider", "pie")

    def test_errors_come_out_of_completed_not_out_of_n(self):
        # A crashed trial dropped from the denominator inflates the rate.
        row = make_row(row=family_row(pie=cell(errors=3)))
        assert (row["n"], row["completed"]) == (30, 27)
        assert any("did not complete" in w for w in warnings_for(row))


class TestItActuallyLandsInTheLedger:
    def test_a_coverage_row_satisfies_every_not_null(self, tmp_path):
        conn = connect(tmp_path / "runs.db")
        insert(conn, make_row())
        stored = conn.execute("SELECT * FROM runs").fetchone()
        assert stored["plan_source"] == "oracle"
        assert stored["model_alias"] is None
        assert json.loads(stored["extra"])["fpr_target"] == 0.05

    def test_the_csv_carries_extra_so_the_diff_shows_it(self, tmp_path):
        conn = connect(tmp_path / "runs.db")
        insert(conn, make_row())
        csv_path = tmp_path / "runs.csv"
        export_csv(conn, csv_path)
        text = csv_path.read_text()
        assert "extra" in text.splitlines()[0]
        assert "fpr_target" in text


class TestMigration:
    """An existing ledger has rows in it, and they have to survive."""

    OLD_SCHEMA = """
    CREATE TABLE runs (
        run_id TEXT PRIMARY KEY, recorded_at TEXT NOT NULL, generated_at TEXT,
        target TEXT NOT NULL, target_url TEXT NOT NULL, viewport TEXT NOT NULL,
        plan_source TEXT NOT NULL, arm TEXT NOT NULL, perception TEXT,
        subagent INTEGER NOT NULL, n INTEGER NOT NULL, completed INTEGER NOT NULL,
        solved INTEGER NOT NULL, flagged INTEGER NOT NULL, solve_p REAL NOT NULL,
        solve_lo REAL NOT NULL, solve_hi REAL NOT NULL, flag_p REAL NOT NULL,
        flag_lo REAL NOT NULL, flag_hi REAL NOT NULL, attribution TEXT NOT NULL,
        model_alias TEXT NOT NULL, model_served TEXT, model_weights TEXT,
        model_quant TEXT, model_context INTEGER, temperature REAL NOT NULL,
        seed TEXT NOT NULL, profile_id TEXT NOT NULL, profile_source TEXT NOT NULL,
        detector_version TEXT NOT NULL, repo_commit TEXT NOT NULL,
        repo_dirty INTEGER NOT NULL, repo_branch TEXT, note TEXT
    );
    """

    def _old_ledger(self, tmp_path):
        path = tmp_path / "runs.db"
        old = sqlite3.connect(path)
        old.executescript(self.OLD_SCHEMA)
        old.execute(
            "INSERT INTO runs (run_id, recorded_at, target, target_url, viewport, plan_source,"
            " arm, subagent, n, completed, solved, flagged, solve_p, solve_lo, solve_hi,"
            " flag_p, flag_lo, flag_hi, attribution, model_alias, temperature, seed,"
            " profile_id, profile_source, detector_version, repo_commit, repo_dirty)"
            " VALUES ('legacy-run', 'x', 'slider', 'u', '1x1', 'agent', 'pie', 0, 8, 8, 8, 0,"
            " 1.0, 0.68, 1.0, 0.0, 0.0, 0.32, '{}', 'local-31b', 0.0, 'abc',"
            " 'ref-synthetic-0001', 'synthetic-fixture', 'slider-1', 'c0ffee', 1)"
        )
        old.commit()
        old.close()
        return path

    def test_existing_rows_survive_and_keep_their_values(self, tmp_path):
        conn = connect(self._old_ledger(tmp_path))
        row = conn.execute("SELECT * FROM runs WHERE run_id = 'legacy-run'").fetchone()
        assert (row["model_alias"], row["temperature"]) == ("local-31b", 0.0)
        assert row["solved"] == 8

    def test_a_model_free_row_can_then_be_inserted(self, tmp_path):
        conn = connect(self._old_ledger(tmp_path))
        insert(conn, make_row())
        assert conn.execute("SELECT COUNT(*) c FROM runs").fetchone()["c"] == 2

    def test_migrating_twice_is_a_no_op(self, tmp_path):
        path = self._old_ledger(tmp_path)
        connect(path).close()
        conn = connect(path)
        assert conn.execute("SELECT COUNT(*) c FROM runs").fetchone()["c"] == 1
