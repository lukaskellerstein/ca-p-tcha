#!/bin/bash
# Launch the project's desktop app on the scratch space, for --cdp-endpoint
# (Electron) repos. The ONLY sanctioned way for an agent to start the app:
#
#   .claude/hooks/playwright-launch.sh npm run dev
#
# Why a wrapper: unlike Playwright's own browsers, the app's name ("Electron")
# is something the user may launch too, so a *persistent* placement rule would
# sweep their windows. This installs the rule only for the launch window,
# verifies the new window landed on the scratch space, registers the launch so
# the ownership gate and the cleanup hook know the instance is agent-started,
# and removes the rule again.
#
# Env overrides: PW_APP_REGEX (default matches Electron and Playwright's
# Chromium builds — the rule it feeds is one-shot and the found window is
# pid-verified, so the breadth is safe), PW_CDP_PORT (default: the repo's own
# DEFAULT_CDP_PORT, via `pw project-cdp-port`). Must run on bash 3.2 (stock
# macOS).

set -u

HOOKS_DIR="$(cd "$(dirname "$0")" && pwd)"
pw() { python3 "$HOOKS_DIR/pw.py" "$@"; }
APP_REGEX="${PW_APP_REGEX:-^(Electron|Chromium|Google Chrome for Testing)$}"
LOG="${TMPDIR:-/tmp}/playwright-hooks/launch-$$.log"

if [ "$#" -eq 0 ]; then
    echo "usage: playwright-launch.sh <command...>" >&2
    exit 2
fi

PORT="${PW_CDP_PORT:-$(pw project-cdp-port 2>/dev/null || true)}"

# A port that already has a listener is NOT this launch's to claim — it is
# someone else's instance (usually the user's), and registering it would mark
# their instance as agent-launched.
if [ -n "$PORT" ] && lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t >/dev/null 2>&1; then
    echo "note: port $PORT already has a listener — not registering it as agent-launched" >&2
    PORT=""
fi

BEFORE_SPACE="$(pw current-space || true)"
# Windows that already exist (a user's own instance) must never be touched.
BEFORE_IDS="$(pw list-windows "$APP_REGEX" || true)"
RULE_LABEL="claude-pw-launch-$$"

pw rule-add "$RULE_LABEL" "$APP_REGEX" || true

mkdir -p "$(dirname "$LOG")"
nohup "$@" >"$LOG" 2>&1 &
APP_PID=$!

WINDOW="$(pw wait-window "$APP_REGEX" 20 "$BEFORE_IDS" "$APP_PID" || true)"

# The rule has done its one job; a persistent one would catch user windows.
pw rule-del "$RULE_LABEL" || true

if [ -n "$WINDOW" ]; then
    WINDOW_ID="${WINDOW%% *}"
    pw park "$WINDOW_ID" || true   # no-op if the rule already placed it
else
    echo "warning: no ${APP_REGEX} window appeared within 20s (log: $LOG)" >&2
fi

# If launch-time activation dragged the desktop anywhere, walk back.
AFTER_SPACE="$(pw current-space || true)"
if [ -n "$BEFORE_SPACE" ] && [ "$AFTER_SPACE" != "$BEFORE_SPACE" ]; then
    pw focus-space "$BEFORE_SPACE" || true
fi

if [ -n "$PORT" ]; then
    pw register-launch "$PORT" "$APP_PID" || true
fi

echo "launched pid=$APP_PID log=$LOG"
