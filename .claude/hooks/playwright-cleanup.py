#!/usr/bin/env python3
"""SessionEnd hook: close what this session opened, and nothing else.

Several sessions share this desktop, so "this session" is literal: a window is
closed only if argv proves automation (pw.was_automated — ancestry is already
gone by now) AND it either descends from this session's Claude process or is
abandoned (nothing holding it, nothing driving it). Hand-opened windows and
other sessions' browsers survive.

Then: kill the app this session launched through playwright-launch.sh, drop
this session's consent grants, remove the placement rules, and destroy the
scratch space if this hook set created it and it is empty.
"""

import contextlib
import os
import signal
import sys

import pw


def main():
    if not pw.yabai_ok():
        sys.exit(0)

    session = pw.session_pid()
    for window in pw.browser_windows():
        pid = window["pid"]
        if not pw.was_automated(pid):
            continue  # opened by hand — never ours to close
        if pw.is_owned_by(pid, session) or pw.is_abandoned(pid):
            pw.close_window(window)

    # Apps launched via the wrapper are registered by port; SIGTERM the
    # launcher this session recorded and the dev server takes the app with it.
    for path in pw.STATE_DIR.glob("launched-*.json"):
        entry = pw._read(path)
        if entry and entry.get("session") == session:
            if pw.pid_alive(entry.get("pid") or 0):
                with contextlib.suppress(Exception):
                    os.kill(entry["pid"], signal.SIGTERM)
            path.unlink(missing_ok=True)

    if session is not None:
        for path in pw.STATE_DIR.glob(f"consent-*-{session}"):
            path.unlink(missing_ok=True)

    # This session's one-shot rule first (sweep_stale_rules spares it — the
    # session pid is still alive while its own SessionEnd hook runs), then any
    # rule left behind by a session that died before its post hook.
    pw.disarm_mcp_placement()
    pw.sweep_stale_rules()
    pw.release_scratch()
    sys.exit(0)


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception:
        sys.exit(0)
