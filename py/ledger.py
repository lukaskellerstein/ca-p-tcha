"""The run ledger — the committed record behind every citable number.

`reports/` is gitignored, so the artefact that produced a figure disappears on a
clean checkout. A number in the thesis needs a run behind it that still exists
(`.claude/rules/07-results.md`), and this is that store: one row per run, holding
the headline rates and the provenance that makes them defensible.

Two design choices worth stating, because both are load-bearing:

- **The schema is the discipline.** Seed, profile, model, detector version and
  target are `NOT NULL` columns. A JSON file can quietly omit the seed and still
  look complete; a column cannot. If a run cannot fill them it does not belong in
  the ledger, and the insert fails loudly instead of recording a number nobody
  can defend later.
- **Recording is deliberate, never automatic.** A campaign produces pilots,
  timing probes and runs that failed for setup reasons. Those are real history
  and they stay in `reports/`, but a ledger that mixes them with measurements is
  one a reader has to second-guess. You add a run when you decide it counts.

The database is binary, so a diff cannot show what changed. Every write therefore
regenerates `data/runs.csv` beside it — that is what makes a change reviewable.
"""

import csv
import json
import sqlite3
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
    run_id            TEXT PRIMARY KEY,
    recorded_at       TEXT    NOT NULL,
    generated_at      TEXT,

    -- what was measured
    target            TEXT    NOT NULL,
    target_url        TEXT    NOT NULL,
    viewport          TEXT    NOT NULL,
    plan_source       TEXT    NOT NULL,
    arm               TEXT    NOT NULL,
    perception        TEXT,
    subagent          INTEGER NOT NULL,

    -- the two outcomes, never one (spec 02 section 1)
    n                 INTEGER NOT NULL,
    completed         INTEGER NOT NULL,
    solved            INTEGER NOT NULL,
    flagged           INTEGER NOT NULL,
    solve_p           REAL    NOT NULL,
    solve_lo          REAL    NOT NULL,
    solve_hi          REAL    NOT NULL,
    flag_p            REAL    NOT NULL,
    flag_lo           REAL    NOT NULL,
    flag_hi           REAL    NOT NULL,
    attribution       TEXT    NOT NULL,

    -- provenance: what a seed cannot fix (spec 02 section 7.3)
    model_alias       TEXT    NOT NULL,
    model_served      TEXT,
    model_weights     TEXT,
    model_quant       TEXT,
    model_context     INTEGER,
    temperature       REAL    NOT NULL,
    seed              TEXT    NOT NULL,
    profile_id        TEXT    NOT NULL,
    profile_source    TEXT    NOT NULL,
    detector_version  TEXT    NOT NULL,
    repo_commit       TEXT    NOT NULL,
    repo_dirty        INTEGER NOT NULL,
    repo_branch       TEXT,

    -- why this run is in the ledger at all
    note              TEXT
);
"""

# The order rows appear in the CSV export, and the order a reader meets them.
COLUMNS = [
    "run_id",
    "recorded_at",
    "target",
    "viewport",
    "plan_source",
    "arm",
    "subagent",
    "n",
    "completed",
    "solved",
    "flagged",
    "solve_p",
    "solve_lo",
    "solve_hi",
    "flag_p",
    "flag_lo",
    "flag_hi",
    "attribution",
    "model_alias",
    "model_served",
    "model_weights",
    "model_quant",
    "model_context",
    "temperature",
    "seed",
    "profile_id",
    "profile_source",
    "detector_version",
    "repo_commit",
    "repo_dirty",
    "repo_branch",
    "perception",
    "generated_at",
    "note",
]


class LedgerError(RuntimeError):
    """A run that cannot be recorded honestly, with the reason."""


def connect(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA)
    return conn


def _viewport(instrument: dict) -> str:
    vp = instrument.get("viewport") or {}
    if not vp.get("width") or not vp.get("height"):
        raise LedgerError(
            "the run record has no viewport. Layout is what the agent perceives, so a rate "
            "without it cannot be compared with any other rate — re-run against a server "
            "that reports it (read_provenance)."
        )
    return f"{vp['width']}x{vp['height']}"


def _weights(model: dict) -> tuple[str | None, str | None, int | None]:
    """The LM Studio weights behind the alias, if the run captured them.

    The alias is a route, not a version: `local-31b` can point at different
    weights next month and the rate would silently not be comparable.
    """
    loaded = model.get("lmstudio_loaded") or []
    # Skip the embedding model, which is loaded but never answers a prompt.
    chat = [m for m in loaded if "embed" not in str(m.get("id", "")).lower()]
    if not chat:
        return (None, None, None)
    top = chat[0]
    return (top.get("id"), top.get("quantization"), top.get("loaded_context_length"))


def row_from_summary(summary: dict, note: str | None = None) -> dict:
    """Flatten a run record into a ledger row, refusing what cannot be defended."""
    run_id = summary.get("run_id")
    if not run_id:
        raise LedgerError(
            "this run record predates run ids, and also predates the detector reporting "
            "'flagged' separately from a wrong answer — its flag rate counts perception "
            "failures as flags. It measures a different quantity and must not be recorded."
        )

    instrument = summary.get("instrument") or {}
    model = summary.get("model") or {}
    repo = summary.get("repo") or {}
    served = model.get("served")
    weights, quant, context = _weights(model)

    trials = summary.get("trials") or []
    subagent = any(t.get("subagent") for t in trials)

    return {
        "run_id": run_id,
        "recorded_at": summary["_recorded_at"],
        "generated_at": summary.get("generated_at"),
        "target": summary["target"],
        "target_url": instrument.get("target_url") or "",
        "viewport": _viewport(instrument),
        "plan_source": summary["plan_source"],
        "arm": summary["arm"],
        "perception": summary.get("perception"),
        "subagent": int(subagent),
        "n": summary["n"],
        "completed": summary.get("completed", summary["n"]),
        "solved": summary["solved"],
        "flagged": summary["flagged"],
        "solve_p": summary["solve_rate"]["p"],
        "solve_lo": summary["solve_rate"]["lo"],
        "solve_hi": summary["solve_rate"]["hi"],
        "flag_p": summary["flag_rate"]["p"],
        "flag_lo": summary["flag_rate"]["lo"],
        "flag_hi": summary["flag_rate"]["hi"],
        "attribution": json.dumps(summary.get("attribution") or {}, sort_keys=True),
        "model_alias": model.get("alias") or "",
        "model_served": ", ".join(served) if isinstance(served, list) else served,
        "model_weights": weights,
        "model_quant": quant,
        "model_context": context,
        "temperature": model.get("temperature"),
        "seed": summary.get("seed") or "",
        "profile_id": instrument.get("profile_id") or "",
        "profile_source": instrument.get("profile_source") or "",
        "detector_version": instrument.get("detector_version") or "",
        "repo_commit": repo.get("commit") or "",
        "repo_dirty": int(bool(repo.get("dirty"))),
        "repo_branch": repo.get("branch"),
        "note": note,
    }


def insert(conn: sqlite3.Connection, row: dict, replace: bool = False) -> None:
    """Add one run. A duplicate is refused unless replacing is asked for."""
    verb = "INSERT OR REPLACE" if replace else "INSERT"
    columns = [c for c in row]
    placeholders = ", ".join(f":{c}" for c in columns)
    try:
        conn.execute(
            f"{verb} INTO runs ({', '.join(columns)}) VALUES ({placeholders})",
            row,
        )
    except sqlite3.IntegrityError as exc:
        if "UNIQUE" in str(exc):
            raise LedgerError(
                f"run {row['run_id']!r} is already in the ledger. Recording it twice would "
                "double-count it in any query — pass --replace if you mean to correct it."
            ) from exc
        # A NOT NULL failure means the run is missing provenance the ledger
        # exists to guarantee. Say which column, rather than "constraint failed".
        raise LedgerError(f"the run is missing provenance the ledger requires: {exc}") from exc
    conn.commit()


def export_csv(conn: sqlite3.Connection, csv_path: Path) -> int:
    """Rewrite the diffable text twin of the database.

    A committed `.db` is binary: a pull request can only say "changed". This is
    what lets a reader see *which* number moved.
    """
    rows = conn.execute(f"SELECT {', '.join(COLUMNS)} FROM runs ORDER BY run_id").fetchall()
    csv_path.parent.mkdir(parents=True, exist_ok=True)
    with csv_path.open("w", newline="") as fh:
        writer = csv.writer(fh)
        writer.writerow(COLUMNS)
        for row in rows:
            writer.writerow(["" if row[c] is None else row[c] for c in COLUMNS])
    return len(rows)


def warnings_for(row: dict) -> list[str]:
    """What a reader must be told about this run, every time it is quoted."""
    out = []
    if row["profile_source"] == "synthetic-fixture":
        out.append(
            "profile is a synthetic-fixture stand-in, not a recorded human — every figure "
            "using this run has to say so"
        )
    if row["repo_dirty"]:
        out.append(
            "the working tree was dirty, so the commit does not fully describe what ran"
        )
    if row["n"] < 10:
        out.append(f"N={row['n']} — the interval is wide; quote it, never the bare rate")
    if row["completed"] < row["n"]:
        out.append(
            f"{row['n'] - row['completed']} of {row['n']} trials did not complete; rates are "
            "over N, not over completed"
        )
    return out
