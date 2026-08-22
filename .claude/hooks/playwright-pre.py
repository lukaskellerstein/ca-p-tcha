#!/usr/bin/env python3
"""PreToolUse hook on mcp__playwright-<slug>__browser_*.

Runs before any browser window can exist, which is the whole point: the
scratch space and the yabai rule are in place first, so the window is *born*
out of the user's sight instead of being swept away after appearing. The rule
is one-shot — the post hook removes it — because in this repo the MCP's own
browser and the user's `npm run browser` are the same Chromium build under the
same app name, so a persistent rule would capture their windows too.

Second job: the CDP ownership gate. It is dormant while .mcp.json runs the MCP
--isolated (its browser is its own, so there is nothing to arbitrate), and
re-arms by itself if anyone points .mcp.json at a --cdp-endpoint again: that
MCP would attach to whatever listens on the port, including an instance the
user started by hand. That instance is theirs, and the call is denied until the
user has been asked and has explicitly agreed (the consent file below).
"""

import json
import os
import sys

import pw


def deny(reason):
    print(
        json.dumps(
            {
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "deny",
                    "permissionDecisionReason": reason,
                }
            }
        )
    )
    sys.exit(0)


def main():
    if not pw.yabai_ok():
        sys.exit(0)

    pw.remember_home()

    # The MCP server spawns its own browser, so the rule must exist before the
    # tool call that triggers the launch. One-shot: pw.MCP_RULE_APP matches the
    # user's `npm run browser` window as well, and the only thing keeping that
    # window safe is how briefly the rule is up.
    pw.arm_mcp_placement()

    port = pw.cdp_port(os.environ.get("CLAUDE_PROJECT_DIR", "."))
    if port is not None and not pw.agent_owns_port(port):
        consent = pw.consent_path(port)
        if not consent.exists():
            deny(
                f"The app on CDP port {port} was started by the user, not by this "
                "session. Do NOT control it. Either start your own instance with "
                ".claude/hooks/playwright-launch.sh, or ask the user for permission "
                "— and only after an explicit yes in the conversation, run: "
                f"touch '{consent}'"
            )

    sys.exit(0)


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception:
        sys.exit(0)  # a broken hook must never fail the tool call
