#!/usr/bin/env python3
"""PostToolUse hook on mcp__playwright-<slug>__browser_* AND on Bash.

Three jobs, in order of how much damage they prevent:

1. Disarm the pre hook's one-shot placement rule. It matches the app name the
   user's own `npm run browser` window carries, so it must not outlive the tool
   call that needed it — and only a browser tool may disarm it, because a Bash
   call running concurrently with a browser launch would otherwise pull the rule
   out from under the window it was armed for.
2. Walk the user back. Rules place windows; what they cannot stop is macOS
   *activation* — a launching browser or a bringToFront() can drag the desktop
   to the scratch space.
3. Belt and braces: any Claude-driven browser window found off the scratch space
   is parked. The Bash trigger is what catches a browser an agent's own script
   launched (`chromium.launch()` in an npx tsx one-off) — no MCP tool fires for
   those, so this is the only hook that ever sees them. A user-opened window
   never qualifies — pw.is_claude_browser() (ancestry or launch registry, never
   argv) is the proof, which is what makes firing on every Bash call safe.
4. The inverse sweep: a USER window the one-shot rule captured while armed is
   given back (pw.evict_foreign_browsers) — the rule cannot tell the two
   browsers apart at creation, so the correction lives here instead.
"""

import json
import sys

import pw


def tool_name():
    try:
        return json.load(sys.stdin).get("tool_name") or ""
    except Exception:
        return ""


def main():
    if not pw.yabai_ok():
        sys.exit(0)

    is_browser_tool = "__browser_" in tool_name()

    scratch = pw.scratch_index()

    if scratch is not None:
        for window in pw.browser_windows():
            if window["space"] != scratch and pw.is_claude_browser(window["pid"]):
                pw.park(window["id"], scratch)
        # The inverse sweep: a USER window the one-shot rule captured while it
        # was armed goes back where it came from. Runs on every trigger, so a
        # capture self-heals on the next tool call even if this one's post
        # never fired.
        pw.evict_foreign_browsers(scratch)

    if is_browser_tool:
        pw.disarm_mcp_placement()

    # Only when the *scratch* space is what became visible: on any other space
    # the user switched there themselves, and moving them would fight their
    # own keystroke.
    home = pw.home_index()
    if (
        scratch is not None
        and home is not None
        and home != scratch
        and pw.current_space_index() == scratch
    ):
        pw.yabai("space", str(home), "--focus")

    sys.exit(0)


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception:
        sys.exit(0)
