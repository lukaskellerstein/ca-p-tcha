"""Add a coverage sweep to the committed ledger (`.claude/rules/07-results.md`).

    uv run python record_coverage.py                    # what the sweep measured
    uv run python record_coverage.py --record -m "why"  # record every cell
    uv run python record_coverage.py --record --family slider

A sweep is not one run. It is N families times two arms of independent
measurements, each with its own trial count and its own interval, so it lands as
one ledger row **per cell** — that is what makes it queryable against the
Experiment 03 matrix, which is the comparison spec 04 exists to make.

## Why a coverage sweep belongs in the ledger at all, when `/api/run` does not

Both bypass perception. The difference is what they are evidence *about*:
`/api/run` is a button that delivers one gesture on demand and reports what
happened, which is a demonstration. A sweep runs a pinned N against every
family's own calibrated detector and produces the flag rates and delivery
ceilings spec 04 §8.2 names as its metrics. Those are the numbers the thesis
argues from, and `reports/` is gitignored, so without this they would not
survive a clean checkout.

What must never happen is the ceiling being read as a solve rate. `plan_source`
is `oracle` on every row and `warnings_for` says so out loud each time one is
recorded — the guard is mechanical, not a note somebody remembered to write.
"""

import argparse
import json
import re
import sys
import time
from pathlib import Path

from ledger import (
    LedgerError,
    connect,
    coverage_cell_is_void,
    coverage_run_id,
    export_csv,
    insert,
    row_from_coverage_cell,
    warnings_for,
)
from provenance import git_revision

REPO_ROOT = Path(__file__).resolve().parent.parent
COVERAGE_PATH = REPO_ROOT / "reports" / "coverage.json"
OPERATING_POINTS = REPO_ROOT / "data" / "operating-points"
DB_PATH = REPO_ROOT / "data" / "runs.db"
CSV_PATH = REPO_ROOT / "data" / "runs.csv"

ARMS = ("pie", "robotic-line")


def thirdparty_versions() -> dict:
    """The pinned third-party versions, read from where they are actually pinned.

    Parsed rather than restated, because a copy in this file would be a second
    source of truth that goes stale silently — and `thirdparty_version` exists
    precisely so a library update cannot change the detector under a run without
    the run record showing it (spec 04 §8.6).
    """
    out = {}
    start = REPO_ROOT / "services" / "gocaptcha" / "start.sh"
    if start.exists():
        found = re.search(r'^IMAGE="([^"]+)"', start.read_text(), re.M)
        if found:
            out["gocaptcha"] = found.group(1)
    pinned = REPO_ROOT / "ts" / "packages" / "lab" / "src" / "thirdparty.ts"
    if pinned.exists():
        caps = re.findall(r"'(@cap\.js/[a-z]+)':\s*'([^']+)'", pinned.read_text())
        if caps:
            out["cap"] = ", ".join(f"{name}@{ver}" for name, ver in sorted(caps))
    return out


def version_for(family: str, versions: dict) -> str | None:
    if family.startswith("gc-"):
        return versions.get("gocaptcha")
    if family == "cap":
        return versions.get("cap")
    return None


def operating_point(family: str, detector_version: str) -> dict | None:
    path = OPERATING_POINTS / f"{family}.{detector_version}.json"
    return json.loads(path.read_text()) if path.exists() else None


def _short(path: Path) -> str:
    """Repo-relative where possible. Printing must never fail after a write."""
    try:
        return str(path.relative_to(REPO_ROOT))
    except ValueError:
        return str(path)


def load_coverage() -> dict:
    if not COVERAGE_PATH.exists():
        print(
            f"No sweep at {COVERAGE_PATH.relative_to(REPO_ROOT)}. Run it first:\n"
            "  cd ts && npm run coverage",
            file=sys.stderr,
        )
        raise SystemExit(1)
    return json.loads(COVERAGE_PATH.read_text())


def show(coverage: dict, recorded: set) -> None:
    rows = coverage.get("rows") or []
    print(
        f"sweep {coverage.get('generated_at')}  "
        f"{len(rows)} families x {len(ARMS)} arms x {coverage.get('trials')} trials  "
        f"difficulty={coverage.get('difficulty')}"
    )
    print(f"\n{'family':12} {'arm':13} {'answered':>10} {'flagged@5%FPR':>15}  note")
    for row in rows:
        void = coverage_cell_is_void(row)
        for arm in ARMS:
            cell = row.get(arm) or {}
            if not cell:
                continue
            answered = cell.get("answered") or {}
            flagged = cell.get("flagged_calibrated") or {}
            labels = []
            if void:
                labels.append("VOID")
            if cell.get("flag_is_degenerate"):
                labels.append("degenerate")
            if cell.get("has_owned_detector") is False:
                labels.append("third-party")
            if coverage_run_id(coverage, row["family"], arm) in recorded:
                labels.append("in ledger")
            print(
                f"{row['family']:12} {arm:13} "
                f"{answered.get('k', 0):>4}/{answered.get('n', 0):<5} "
                f"{flagged.get('k', 0):>6}/{flagged.get('n', 0):<8} "
                f" {', '.join(labels)}"
            )
    print("\nRecord the sweep with:  uv run python record_coverage.py --record -m 'why it counts'")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--record", action="store_true", help="write the cells to the ledger")
    parser.add_argument("--family", help="record only this family")
    parser.add_argument("-m", "--note", help="why this sweep belongs in the ledger")
    parser.add_argument("--replace", action="store_true", help="overwrite cells already recorded")
    args = parser.parse_args()

    coverage = load_coverage()
    conn = connect(DB_PATH)
    recorded = {r["run_id"] for r in conn.execute("SELECT run_id FROM runs")}

    if not args.record:
        show(coverage, recorded)
        return 0

    if not coverage.get("generated_at"):
        print("REFUSED: the sweep has no generated_at, so its rows cannot be identified.", file=sys.stderr)
        return 1

    repo = git_revision(REPO_ROOT)
    versions = thirdparty_versions()
    recorded_at = time.strftime("%Y-%m-%dT%H:%M:%S")
    rows = [r for r in coverage.get("rows") or [] if not args.family or r["family"] == args.family]
    if not rows:
        print(f"No family named {args.family!r} in the sweep.", file=sys.stderr)
        return 1

    written, skipped, void_families, recorded_rows = 0, 0, set(), []
    nothing_ran = []
    for family_row in rows:
        if coverage_cell_is_void(family_row):
            void_families.add(family_row["family"])
        for arm in ARMS:
            if not family_row.get(arm):
                continue
            row = row_from_coverage_cell(
                coverage,
                family_row,
                arm,
                operating_point=operating_point(
                    family_row["family"], family_row.get("detector_version", "")
                ),
                thirdparty_version=version_for(family_row["family"], versions),
                # GoCaptcha generates its own challenges, so nothing here knows
                # their answer — see `oracle_available` in ledger.py.
                oracle_available=not family_row["family"].startswith("gc-"),
                repo=repo,
                recorded_at=recorded_at,
                note=args.note,
            )
            # A cell where every trial errored measured nothing. The disabled
            # vendor targets are the case that matters: 30/30 errors is the
            # "ships disabled" guarantee working, not a rate, and a row of zeros
            # in a ledger of measurements would read as "the vendor never
            # flagged us" to anyone scanning the CSV.
            if row["completed"] == 0:
                nothing_ran.append(f"{family_row['family']}/{arm}")
                continue
            try:
                insert(conn, row, replace=args.replace)
            except LedgerError as exc:
                print(f"  skipped {row['run_id']}: {exc}", file=sys.stderr)
                skipped += 1
                continue
            written += 1
            recorded_rows.append(row)

    total = export_csv(conn, CSV_PATH)
    print(f"recorded  {written} cells from the sweep of {coverage['generated_at']}")
    if skipped:
        print(f"          {skipped} skipped (already present — pass --replace to correct them)")
    if nothing_ran:
        print(
            f"          {len(nothing_ran)} cells not recorded — every trial errored, so nothing "
            f"was measured: {', '.join(nothing_ran)}"
        )

    # Every caveat any recorded row carries, deduped — the union rather than a
    # sample, so a warning that applies to only some families (third-party,
    # degenerate) is still said out loud instead of depending on which row
    # happened to be first.
    seen = set()
    for row in recorded_rows:
        for warning in warnings_for(row):
            if warning not in seen:
                seen.add(warning)
                print(f"  NOTE   {warning}")
    if void_families:
        print(
            f"  VOID   {', '.join(sorted(void_families))} — the negative control escaped the "
            "calibrated cut. Those rows are recorded because the escape is the finding, "
            "but no rate in them is quotable (spec 04 §3.5)."
        )
    print(f"ledger    {_short(DB_PATH)} ({total} runs)")
    print(f"          {_short(CSV_PATH)} regenerated — commit both")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
