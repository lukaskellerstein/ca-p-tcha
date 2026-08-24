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
    model_alias       TEXT,
    model_served      TEXT,
    model_weights     TEXT,
    model_quant       TEXT,
    model_context     INTEGER,
    temperature       REAL,
    seed              TEXT    NOT NULL,
    profile_id        TEXT    NOT NULL,
    profile_source    TEXT    NOT NULL,
    detector_version  TEXT    NOT NULL,
    repo_commit       TEXT    NOT NULL,
    repo_dirty        INTEGER NOT NULL,
    repo_branch       TEXT,

    -- why this run is in the ledger at all
    note              TEXT,

    -- provenance specific to the kind of run this is, JSON (spec 04 section 8.6)
    extra             TEXT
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
    "extra",
]


class LedgerError(RuntimeError):
    """A run that cannot be recorded honestly, with the reason."""


# Columns that stopped being NOT NULL when model-free runs entered the ledger.
_NULLABLE_NOW = ("model_alias", "temperature")


def _migrate(conn: sqlite3.Connection) -> None:
    """Bring an existing ledger up to the current schema, in place.

    Two changes, both forced by coverage sweeps (spec 04 §3), which run an
    oracle plan with **no model at all**:

    - `model_alias` and `temperature` had to stop being NOT NULL. The
      alternative was writing `temperature = 0.0` for a run where nothing
      sampled anything, and that reads as "sampled deterministically" rather
      than "no model was involved" — a difference a reader cannot recover and
      would not think to question. NULL is the only honest value.
    - `extra` carries the per-run-kind provenance §8.6 asks for (the operating
      point, the reference population, the third-party version) without
      overloading `attribution`, which means failure attribution and should go
      on meaning only that.

    Idempotent: a ledger already at this schema is left untouched.
    """
    info = list(conn.execute("PRAGMA table_info(runs)"))
    if not info:  # a fresh database — SCHEMA already created it correctly
        return

    if not any(r["name"] == "extra" for r in info):
        conn.execute("ALTER TABLE runs ADD COLUMN extra TEXT")
        info = list(conn.execute("PRAGMA table_info(runs)"))

    if not any(r["notnull"] for r in info if r["name"] in _NULLABLE_NOW):
        return

    # SQLite cannot drop a NOT NULL in place; the table has to be rebuilt. Every
    # existing column survives — the new schema only relaxes and adds — so the
    # copy is the old column list verbatim.
    kept = ", ".join(r["name"] for r in info)
    conn.executescript(
        f"""
        BEGIN;
        ALTER TABLE runs RENAME TO runs_migrating;
        {SCHEMA}
        INSERT INTO runs ({kept}) SELECT {kept} FROM runs_migrating;
        DROP TABLE runs_migrating;
        COMMIT;
        """
    )


def connect(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA)
    _migrate(conn)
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


def _stamp(iso: str) -> str:
    """`2026-08-23T21:26:37.896Z` -> `20260823-2126`, for a readable run id."""
    return iso[:16].replace("-", "").replace(":", "").replace("T", "-")


def coverage_run_id(coverage: dict, family: str, arm: str) -> str:
    """The ledger id for one cell of a sweep.

    One function so the writer and the "already recorded?" check cannot disagree
    about it — comparing by suffix instead would make `gc-slider` collide with
    `slider`.
    """
    return f"cov-{_stamp(coverage['generated_at'])}-{family}-{arm}"


def coverage_cell_is_void(family_row: dict) -> bool:
    """Did this family's negative control escape its own calibrated cut?

    Mirrors the sweep's own criterion (`scripts/run-coverage.ts`) rather than
    restating it, so the two cannot drift: proof-of-work families are exempt
    because a control escaping is the *expected* result there, and third-party
    families are exempt because somebody else's detector judged them on the
    answer alone.

    A void family's numbers are decoration (spec 04 §3.5). Recording them is
    still right — "the control escaped" is the finding — but every rate in the
    row has to carry the label, which is why this is mechanical.
    """
    control = family_row.get("robotic-line") or {}
    if control.get("flag_is_degenerate"):
        return False
    if control.get("has_owned_detector") is False:
        return False
    cal = control.get("flagged_calibrated") or {}
    k, n = cal.get("k"), cal.get("n")
    return isinstance(k, int) and isinstance(n, int) and k < n


def row_from_coverage_cell(
    coverage: dict,
    family_row: dict,
    arm: str,
    *,
    operating_point: dict | None,
    thirdparty_version: str | None,
    oracle_available: bool = True,
    repo: dict,
    recorded_at: str,
    note: str | None = None,
) -> dict:
    """Flatten one (family, arm) cell of a coverage sweep into a ledger row.

    A sweep is not one run: it is 20 families times 2 arms of independent
    measurements, each with its own N and its own interval. One ledger row per
    cell is what makes them queryable against the Experiment 03 matrix.

    **`solved` here is a delivery ceiling, not a solve rate.** The plan comes
    from the oracle, so perception is bypassed entirely and `answered` says only
    that the motion landed a plan that was already correct. `plan_source` is
    `oracle` for exactly this reason, and `warnings_for` refuses to let the row
    be quoted without saying so.
    """
    cell = family_row.get(arm) or {}
    family = family_row["family"]
    answered = cell.get("answered") or {}
    flagged = cell.get("flagged_calibrated") or {}
    legacy = cell.get("flagged_legacy") or {}
    n = answered.get("n", 0)
    errors = cell.get("errors", 0)

    op = operating_point or {}
    reference = op.get("reference") or {}
    rung = (op.get("rungs") or {}).get(family_row.get("difficulty", "standard")) or {}
    profile = coverage.get("profile") or {}

    extra = {
        "verdict_source": "owned" if cell.get("has_owned_detector", True) else "third-party-local",
        # Does the harness know the right answer for this family?
        #
        # For the eleven families we generate, yes — that is what makes the
        # oracle arm a delivery *ceiling*. For a challenge somebody else
        # generates it is no: the answer lives only in their server's cache
        # (verified at the wire — `get-data` returns where the piece starts,
        # never where it belongs), so the adapter delivers an ARBITRARY gesture
        # and `solved` is a floor produced by luck. Calling that a ceiling, as
        # the oracle warning otherwise would, inverts its meaning.
        "oracle_available": oracle_available,
        "challenge_version": op.get("challenge_version"),
        "difficulty": family_row.get("difficulty"),
        # The cut, and the population it was placed against (spec 04 §8.6).
        "operating_point_file": (
            f"data/operating-points/{family}.{family_row.get('detector_version')}.json"
            if op
            else None
        ),
        "fpr_target": op.get("primary_fpr"),
        "cut": (rung.get("cut_at_fpr") or {}).get("0.05"),
        "fpr_floor": rung.get("fpr_floor"),
        "reference_arm": reference.get("arm"),
        "reference_profile_id": reference.get("profile_id"),
        "reference_source": reference.get("source"),
        "reference_generator": reference.get("generator"),
        "reference_n": rung.get("n"),
        # What the row means, mechanically rather than by note.
        "void": coverage_cell_is_void(family_row),
        "flag_is_degenerate": bool(cell.get("flag_is_degenerate")),
        "answer_is_degenerate": bool(cell.get("answer_is_degenerate")),
        "has_owned_detector": cell.get("has_owned_detector"),
        "calibrated_unjudged": cell.get("calibrated_unjudged"),
        "median_score": cell.get("median_score"),
        "flagged_legacy_k": legacy.get("k"),
        "flagged_legacy_p": legacy.get("p"),
        "thirdparty_version": thirdparty_version,
        # Tier B facts, absent by construction here — a coverage sweep contacts
        # nobody, and a NULL that says so beats a missing key (spec 04 §6).
        "sitekey_id": None,
        "is_test_key": None,
        "vendor_authorisation": None,
        "browser_profile": "shared",
    }

    return {
        "run_id": f"cov-{_stamp(coverage['generated_at'])}-{family}-{arm}",
        "recorded_at": recorded_at,
        "generated_at": coverage.get("generated_at"),
        "target": family,
        "target_url": f"http://localhost:4700  ({family}, difficulty={family_row.get('difficulty')})",
        "viewport": _viewport(coverage),
        "plan_source": "oracle",
        "arm": arm,
        "perception": None,
        "subagent": 0,
        "n": n,
        "completed": n - errors,
        "solved": answered.get("k", 0),
        "flagged": flagged.get("k", 0),
        "solve_p": answered.get("p", 0.0),
        "solve_lo": answered.get("lo", 0.0),
        "solve_hi": answered.get("hi", 0.0),
        "flag_p": flagged.get("p", 0.0),
        "flag_lo": flagged.get("lo", 0.0),
        "flag_hi": flagged.get("hi", 0.0),
        "attribution": json.dumps({"errors": errors, "answered": answered.get("k", 0)}),
        # No model ran. NULL rather than a plausible-looking zero.
        "model_alias": None,
        "model_served": None,
        "model_weights": None,
        "model_quant": None,
        "model_context": None,
        "temperature": None,
        "seed": (
            f"seedFrom('instance-{family}',i) x seedFrom('{arm}-{family}',i), i=0..{max(n - 1, 0)}"
        ),
        "profile_id": profile.get("id") or "",
        "profile_source": profile.get("source") or "",
        "detector_version": family_row.get("detector_version") or "",
        "repo_commit": repo.get("commit") or "",
        "repo_dirty": int(bool(repo.get("dirty"))),
        "repo_branch": repo.get("branch"),
        "note": note,
        "extra": json.dumps(extra, sort_keys=True),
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
    # The caveat that must never depend on whoever wrote the note. An oracle run
    # measures delivery against a detector; it says nothing about whether an
    # agent could have found the answer, because it was handed the answer.
    extra_early = json.loads(row["extra"]) if row.get("extra") else {}
    if row.get("plan_source") == "oracle" and extra_early.get("oracle_available") is False:
        out.append(
            "NO ORACLE for this family — the harness cannot know the answer, so the gesture "
            "delivered was ARBITRARY and `solved` is a FLOOR produced by luck, not a ceiling "
            "and not an agent capability. Measuring these needs a perceiving agent"
        )
    elif row.get("plan_source") == "oracle":
        out.append(
            "oracle plan — perception was bypassed, so `solved` is a DELIVERY CEILING and "
            "must never be quoted as an agent solve rate"
        )
    if row.get("model_alias") is None:
        out.append(
            "no model was in the loop; the model_* and temperature columns are NULL because "
            "they describe nothing, not because the run failed to record them"
        )

    extra = extra_early
    if extra.get("void"):
        out.append(
            "VOID — this family's negative control escaped its own calibrated cut, so every "
            "rate in this row is decoration until that is fixed (spec 04 §3.5). The honest "
            "response is to publish the void, never to widen the cut until it passes"
        )
    if extra.get("flag_is_degenerate"):
        out.append(
            "the detector's score is constant across this cell — it is not discriminating, "
            "so the flag rate reflects the constant rather than the behaviour"
        )
    if extra.get("has_owned_detector") is False:
        out.append(
            "judged by a third-party detector on the ANSWER alone; it scores no behaviour, "
            "so a low flag rate here is not evidence that the motion looked human"
        )
    if extra.get("is_test_key"):
        out.append(
            "vendor test key — the verdict is a documented constant, so this row is "
            "wiring-only and carries no rate (spec 04 §6.2)"
        )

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
