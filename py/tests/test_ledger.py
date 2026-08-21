"""The committed run ledger (`.claude/rules/07-results.md`).

The ledger's whole job is that a number in the thesis has a run behind it which
still exists and is described well enough to defend. So these assertions are
about what it *refuses*: a run missing its provenance, a run whose flag rate
means something different, and the same run counted twice.
"""

import sqlite3

import pytest
from ledger import LedgerError, connect, export_csv, insert, row_from_summary, warnings_for


def summary(**over) -> dict:
    base = {
        "run_id": "slider-agent-pie-20260821-212400",
        "_recorded_at": "2026-08-22T00:00:00",
        "generated_at": "2026-08-21T21:38:00",
        "target": "slider",
        "plan_source": "agent",
        "arm": "pie",
        "perception": "omniparser",
        "n": 8,
        "completed": 8,
        "solved": 8,
        "flagged": 0,
        "solve_rate": {"p": 1.0, "lo": 0.68, "hi": 1.0},
        "flag_rate": {"p": 0.0, "lo": 0.0, "hi": 0.32},
        "attribution": {"solved": 8},
        "seed": "28b35c13d86231aef6461c89eaf28d74",
        "model": {
            "alias": "local-31b",
            "served": ["local-31b"],
            "temperature": 0.0,
            "lmstudio_loaded": [
                {"id": "text-embedding-nomic", "quantization": "Q4_K_M"},
                {"id": "google/gemma-4-31b", "quantization": "Q4_K_M", "loaded_context_length": 262144},
            ],
        },
        "instrument": {
            "target_url": "http://localhost:4700",
            "viewport": {"width": 756, "height": 413},
            "profile_id": "ref-synthetic-0001",
            "profile_source": "synthetic-fixture",
            "detector_version": "slider-1",
        },
        "repo": {"commit": "5a2bf8f", "dirty": True, "branch": "lukas/02-agent-perception"},
        "trials": [{"subagent": False} for _ in range(8)],
    }
    base.update(over)
    return base


class TestWhatItRecords:
    def test_keeps_both_outcomes_and_both_intervals(self):
        row = row_from_summary(summary())
        assert (row["solved"], row["n"]) == (8, 8)
        assert (row["flagged"], row["flag_hi"]) == (0, 0.32)
        # A bare rate invites belief to two significant figures (§7.2).
        assert row["solve_lo"] < row["solve_p"]

    def test_pins_the_weights_behind_the_alias(self):
        row = row_from_summary(summary())
        # The alias is a route; it can point at other weights next month.
        assert row["model_alias"] == "local-31b"
        assert row["model_weights"] == "google/gemma-4-31b"
        assert row["model_context"] == 262144

    def test_records_n_and_completed_separately(self):
        row = row_from_summary(summary(n=8, completed=6))
        assert (row["n"], row["completed"]) == (8, 6)

    def test_notes_whether_a_subagent_perceived(self):
        assert row_from_summary(summary())["subagent"] == 0
        assert row_from_summary(summary(trials=[{"subagent": True}]))["subagent"] == 1


class TestWhatItRefuses:
    def test_a_record_predating_the_flagged_definition(self):
        # Its flag rate counts perception failures as flags — a different
        # quantity under the same name.
        with pytest.raises(LedgerError, match="different quantity"):
            row_from_summary(summary(run_id=None))

    def test_a_run_with_no_viewport(self):
        s = summary()
        s["instrument"] = dict(s["instrument"], viewport=None)
        with pytest.raises(LedgerError, match="viewport"):
            row_from_summary(s)

    def test_missing_provenance_fails_the_insert_loudly(self, tmp_path):
        conn = connect(tmp_path / "runs.db")
        row = row_from_summary(summary())
        row["seed"] = None  # a rate whose motor half cannot be reproduced
        with pytest.raises(LedgerError, match="missing provenance"):
            insert(conn, row)

    def test_the_same_run_cannot_be_counted_twice(self, tmp_path):
        conn = connect(tmp_path / "runs.db")
        insert(conn, row_from_summary(summary()))
        with pytest.raises(LedgerError, match="already in the ledger"):
            insert(conn, row_from_summary(summary()))

    def test_but_a_correction_is_allowed_explicitly(self, tmp_path):
        conn = connect(tmp_path / "runs.db")
        insert(conn, row_from_summary(summary()))
        insert(conn, row_from_summary(summary(solved=7)), replace=True)
        assert conn.execute("SELECT solved FROM runs").fetchone()["solved"] == 7


class TestWhatItWarnsAbout:
    def test_a_stand_in_profile_is_never_silently_human(self):
        assert any("synthetic-fixture" in w for w in warnings_for(row_from_summary(summary())))

    def test_a_dirty_tree_is_flagged(self):
        assert any("dirty" in w for w in warnings_for(row_from_summary(summary())))

    def test_a_small_n_is_flagged(self):
        row = row_from_summary(summary(n=3, solved=0, completed=3))
        assert any("N=3" in w for w in warnings_for(row))

    def test_incomplete_trials_are_flagged(self):
        row = row_from_summary(summary(n=8, completed=6))
        assert any("did not complete" in w for w in warnings_for(row))


class TestDiffableExport:
    def test_csv_twin_is_written_so_a_binary_db_stays_reviewable(self, tmp_path):
        conn = connect(tmp_path / "runs.db")
        insert(conn, row_from_summary(summary()))
        csv_path = tmp_path / "runs.csv"
        assert export_csv(conn, csv_path) == 1

        text = csv_path.read_text()
        assert "run_id" in text.splitlines()[0]
        assert "slider-agent-pie-20260821-212400" in text
        assert "google/gemma-4-31b" in text

    def test_export_is_ordered_so_a_diff_shows_only_real_changes(self, tmp_path):
        conn = connect(tmp_path / "runs.db")
        insert(conn, row_from_summary(summary(run_id="b-run")))
        insert(conn, row_from_summary(summary(run_id="a-run")))
        csv_path = tmp_path / "runs.csv"
        export_csv(conn, csv_path)
        lines = csv_path.read_text().splitlines()
        # Stable order, or every insert rewrites unrelated rows and the diff
        # stops being readable — which is the only reason the CSV exists.
        assert lines[1].startswith("a-run") and lines[2].startswith("b-run")


def test_the_schema_survives_being_opened_twice(tmp_path):
    connect(tmp_path / "runs.db").close()
    conn = connect(tmp_path / "runs.db")
    assert isinstance(conn, sqlite3.Connection)
