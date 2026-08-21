"""Add a run to the committed ledger (`.claude/rules/07-results.md`).

    uv run python record_run.py                       # list what can be recorded
    uv run python record_run.py <run_id> [-m "why"]   # record one run
    uv run python record_run.py <run_id> --replace    # correct one already there

Recording is deliberate. A campaign leaves pilots, timing probes and runs that
failed for setup reasons; they stay in `reports/` where they happened, and the
ledger holds the runs you decided are measurements. A ledger you have to
second-guess is worth less than a short one.
"""

import argparse
import glob
import json
import sys
import time
from pathlib import Path

from ledger import LedgerError, connect, export_csv, insert, row_from_summary, warnings_for

REPO_ROOT = Path(__file__).resolve().parent.parent
RUNS_DIR = REPO_ROOT / "reports" / "exp02"
DB_PATH = REPO_ROOT / "data" / "runs.db"
CSV_PATH = REPO_ROOT / "data" / "runs.csv"


def load_summaries() -> dict:
    """Every run record on disk, newest last, keyed by run id."""
    out = {}
    for path in sorted(glob.glob(str(RUNS_DIR / "trials-*.json"))):
        summary = json.loads(Path(path).read_text())
        run_id = summary.get("run_id")
        if run_id:
            summary["_path"] = path
            out[run_id] = summary
    return out


def show_available(summaries: dict, recorded: set) -> None:
    if not summaries:
        print(f"No run records with a run id in {RUNS_DIR}.")
        return
    print(f"{'':2} {'run_id':46} {'N':>3} {'solved':>7} {'flagged':>8}  in ledger")
    for run_id, s in summaries.items():
        mark = "*" if run_id in recorded else " "
        print(
            f"{mark:2} {run_id:46} {s['n']:3} {s['solved']:7} {s['flagged']:8}"
            f"  {'yes' if run_id in recorded else 'no'}"
        )
    print("\nRecord one with:  uv run python record_run.py <run_id> -m 'why it counts'")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run_id", nargs="?", help="which run to record")
    parser.add_argument("-m", "--note", help="why this run belongs in the ledger")
    parser.add_argument(
        "--replace", action="store_true", help="overwrite a run already in the ledger"
    )
    args = parser.parse_args()

    summaries = load_summaries()
    conn = connect(DB_PATH)
    recorded = {r["run_id"] for r in conn.execute("SELECT run_id FROM runs")}

    if not args.run_id:
        show_available(summaries, recorded)
        return 0

    summary = summaries.get(args.run_id)
    if summary is None:
        print(f"No run record named {args.run_id!r} in {RUNS_DIR}.", file=sys.stderr)
        show_available(summaries, recorded)
        return 1

    summary["_recorded_at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    try:
        row = row_from_summary(summary, note=args.note)
        insert(conn, row, replace=args.replace)
    except LedgerError as exc:
        print(f"REFUSED: {exc}", file=sys.stderr)
        return 1

    total = export_csv(conn, CSV_PATH)
    print(f"recorded  {row['run_id']}")
    print(
        f"          {row['solved']}/{row['n']} solved "
        f"[{row['solve_lo']:.0%}, {row['solve_hi']:.0%}]   "
        f"{row['flagged']}/{row['n']} flagged "
        f"[{row['flag_lo']:.0%}, {row['flag_hi']:.0%}]"
    )
    for warning in warnings_for(row):
        print(f"  NOTE   {warning}")
    print(f"ledger    {DB_PATH.relative_to(REPO_ROOT)} ({total} runs)")
    print(f"          {CSV_PATH.relative_to(REPO_ROOT)} regenerated — commit both")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
