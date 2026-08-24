#!/usr/bin/env python3
"""Shared library for the Playwright hooks. yabai/macOS only.

Guarantees enforced across the hook set:

  - A browser driven by a Claude session is *born* on a scratch space (yabai
    rules installed before launch), never rendered on the user's space, never
    focused, and closed when the session ends.
  - A browser or app the user started is never moved, never closed, and never
    driven without asking (the PreToolUse gate blocks it).

Every entry point degrades to a no-op when yabai is unreachable, so a hook can
never fail the tool call it is attached to.

Ownership has two grains:
  - is_claude_browser() decides what may be MOVED: a Claude Code process in the
    ancestry, or a window answering on a port this session's launch wrapper
    registered. Argv is deliberately NOT trusted here — in a repo whose own
    tooling launches Playwright's browser build (the shared-CDP-browser
    pattern), `ms-playwright` in argv is exactly what the USER's window carries.
  - was_automated() decides what may be CLOSED, and reads argv alone — by the
    time closing matters the session is gone and launchd has reparented the
    tree, so ancestry has evaporated while flags survive. On top of it the
    cleanup hook requires descent from *this* session or proven abandonment
    (no living owner, no live driver), because several sessions — and the user's
    own launches — share this desktop.
"""

import json
import os
import platform
import re
import signal
import subprocess
import sys
import tempfile
from pathlib import Path

STATE_DIR = Path(tempfile.gettempdir()) / "playwright-hooks"
SCRATCH_STATE = STATE_DIR / "scratch-space.json"
# Last space the user was on that was not scratch — the post hook's way home.
HOME_STATE = STATE_DIR / "home-space.json"

SCRATCH_LABEL = "playwright"
RULE_LABEL_PREFIX = "claude-pw"

# App names (lowercased) a Claude-driven browser can appear under. "google
# chrome" is in the set even though nothing here should ever launch it: left
# out, a window under that name is *invisible* to the sweep and the cleanup,
# which is how an MCP default of `--browser chrome` put one on the user's
# desktop and left it there (measured 2026-08-23). Breadth is safe because
# every caller re-checks ownership — is_claude_browser() to move, was_automated()
# plus descent to close. Breadth in a yabai *rule* would not be; see
# MCP_RULE_APP.
BROWSER_APPS = frozenset(
    {
        "chromium",
        "chrome for testing",
        "google chrome for testing",
        "google chrome",
        "electron",
    }
)

# The app regex the placement rule covers. Narrow on purpose, and narrower than
# BROWSER_APPS: a yabai rule fires at window *creation*, where there is no pid
# to check ownership against, so it must only name apps the user does not run
# as themselves. Playwright's bundled chromium build qualifies — .mcp.json pins
# `--browser chromium` precisely to keep the MCP inside this set and out of the
# user's own Google Chrome.
#
# Even so it is not persistent: this repo's `npm run browser` launches that same
# build under that same name, so the rule is armed for the length of one tool
# call (arm_mcp_placement) and torn down again — the one-shot discipline
# playwright-launch.sh already uses.
MCP_RULE_APP = "^(Chromium|Google Chrome for Testing)$"

# Argv markers that survive reparenting. Playwright's browsers live under an
# ms-playwright cache with playwright_* profiles; an attached app carries the
# debugging port Playwright connects to.
PLAYWRIGHT_COMMAND_MARKERS = ("ms-playwright", "playwright_", "playwright-core")
ATTACHED_COMMAND_MARKERS = ("--remote-debugging-port",)

# A Claude Code process by name or install path — the versioned binary reports
# its version as its name, so the path is checked as well.
CLAUDE_PROCESS_MARKERS = (".local/share/claude/", "claudecode.app", "/bin/claude")

# Roots that mean a process tree still belongs to somebody (terminal,
# multiplexer, Claude itself). Anything else at the root of a launchd-adopted
# chain is a dev server whose starter has exited.
SESSION_ROOTS = frozenset(
    {"tmux", "screen", "zellij", "ghostty", "iterm2", "terminal", "alacritty",
     "kitty", "wezterm", "warp", "login", "sshd", "claude"}
)

CDP_ENDPOINT_RE = re.compile(r"--cdp-endpoint[=\s]\S*?:(\d{2,5})\b")
DEBUG_PORT_RE = re.compile(r"--remote-debugging-port[=\s](\d{2,5})\b")
DEFAULT_CDP_PORT_RE = re.compile(r"DEFAULT_CDP_PORT\s*=\s*(\d{2,5})\b")

_HOOK_WRAPPERS = ("python", "sh", "bash", "zsh", "dash", "env")


# --------------------------------------------------------------------------
# process helpers
# --------------------------------------------------------------------------


def run(cmd, timeout=5):
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    except Exception:
        return None
    return result.stdout if result.returncode == 0 else None


def run_json(cmd, timeout=5):
    out = run(cmd, timeout)
    try:
        return json.loads(out) if out is not None else None
    except Exception:
        return None


_PROCESS_TABLE = None
_COMMAND_LINES = {}


def _process_table():
    """pid -> (ppid, basename). macOS has no /proc, so one ps sweep, memoised."""
    global _PROCESS_TABLE
    if _PROCESS_TABLE is None:
        _PROCESS_TABLE = {}
        for line in (run(["ps", "-axo", "pid=,ppid=,comm="]) or "").splitlines():
            parts = line.split(None, 2)
            if len(parts) < 3:
                continue
            try:
                _PROCESS_TABLE[int(parts[0])] = (int(parts[1]), Path(parts[2]).name.lower())
            except ValueError:
                continue
    return _PROCESS_TABLE


def forget_processes():
    """Drop the ps caches — required across any wait for a new process."""
    global _PROCESS_TABLE
    _PROCESS_TABLE = None
    _COMMAND_LINES.clear()


def _command_line(pid):
    if pid not in _COMMAND_LINES:
        _COMMAND_LINES[pid] = (run(["ps", "-p", str(pid), "-o", "command="]) or "").strip().lower()
    return _COMMAND_LINES[pid]


def _process_name(pid):
    entry = _process_table().get(pid)
    return entry[1] if entry else ""


def _ancestor_pids(pid):
    """Chain above pid, nearest first, stopping short of launchd."""
    chain, seen = [], set()
    entry = _process_table().get(pid)
    parent = entry[0] if entry else None
    while parent and parent > 1 and parent not in seen:
        seen.add(parent)
        chain.append(parent)
        entry = _process_table().get(parent)
        parent = entry[0] if entry else None
    return chain


def pid_alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except Exception:
        return False


def session_pid():
    """The Claude Code process this hook runs under — found by position (the
    first non-shell/interpreter ancestor), so it holds for any binary name."""
    for pid in _ancestor_pids(os.getpid()):
        name = _process_name(pid).lstrip("-")
        if not name.startswith(_HOOK_WRAPPERS):
            return pid
    return None


def _is_claude_process(pid):
    if _process_name(pid).split(None, 1)[:1] == ["claude"]:
        return True
    command = _command_line(pid)
    return any(marker in command for marker in CLAUDE_PROCESS_MARKERS)


def is_owned_by(pid, session):
    return bool(pid and session and session in _ancestor_pids(pid))


def was_automated(pid):
    """Argv says this was started under automation. The close-path grain."""
    if not pid:
        return False
    command = _command_line(pid)
    return any(m in command for m in PLAYWRIGHT_COMMAND_MARKERS + ATTACHED_COMMAND_MARKERS)


def _has_living_owner(pid):
    """The tree above pid is still rooted in something that owns it."""
    chain = _ancestor_pids(pid)
    if not chain:
        return False
    if any(_is_claude_process(a) for a in chain):
        return True
    name = _process_name(chain[-1])
    if name.startswith("-"):  # a login shell — someone is sitting at it
        return True
    return (name.split(None, 1)[:1] or [""])[0] in SESSION_ROOTS


def claimed_cdp_ports():
    """Ports a live MCP server is attached to (--cdp-endpoint on its argv)."""
    ports = set()
    for line in (run(["ps", "-axo", "command="]) or "").splitlines():
        for match in CDP_ENDPOINT_RE.finditer(line):
            ports.add(int(match.group(1)))
    return ports


def listener_pids(port):
    out = run(["lsof", "-nP", f"-iTCP:{port}", "-sTCP:LISTEN", "-t"]) or ""
    return {int(t) for t in out.split() if t.isdigit()}


def _driven_by_live_session(pid):
    """A live MCP server is attached to the port this process serves. Electron
    sets its port from inside the main process, so argv can be silent — then
    the question is turned around: who listens on the claimed ports."""
    ports = claimed_cdp_ports()
    if not ports:
        return False
    match = DEBUG_PORT_RE.search(_command_line(pid))
    if match:
        return int(match.group(1)) in ports
    return any(pid in listener_pids(p) for p in ports)


def _launched_by_wrapper(pid):
    """The process descends from a launcher playwright-launch.sh registered.

    Descent, not port-matching, on purpose: "listens on a registered port"
    would also match the USER's instance if a wrapper run ever registered a
    port their browser was already holding — and this predicate feeds the move
    grain, where a false positive means sweeping their window away."""
    chain = [pid] + _ancestor_pids(pid)
    for path in STATE_DIR.glob("launched-*.json"):
        entry = _read(path)
        if entry and entry.get("pid") in chain and pid_alive(entry["pid"]):
            return True
    return False


def is_claude_browser(pid):
    """A Claude session created this window or launched it via the wrapper.
    The MOVE grain — narrow enough that a user-opened window can never satisfy
    it. Ancestry only, in both branches: argv markers and a live server's port
    claim both also fit a window the USER launched (their own `npm run browser`
    is Playwright's build, and their shared CDP browser is what the MCP server
    attaches to), so neither may move anything."""
    if not pid:
        return False
    if any(_is_claude_process(a) for a in _ancestor_pids(pid)):
        return True
    return _launched_by_wrapper(pid)


def is_abandoned(pid):
    """Automated, nothing above it still holding it, nothing driving it."""
    return (
        was_automated(pid)
        and not _has_living_owner(pid)
        and not _driven_by_live_session(pid)
    )


# --------------------------------------------------------------------------
# yabai
# --------------------------------------------------------------------------


def yabai(*args):
    return run(["yabai", "-m", *args])


def yabai_json(*args):
    return run_json(["yabai", "-m", *args])


def yabai_ok():
    return platform.system() == "Darwin" and yabai_json("query", "--spaces") is not None


def spaces():
    return yabai_json("query", "--spaces") or []


def browser_windows():
    return [
        {
            "id": w.get("id"),
            "pid": w.get("pid"),
            "space": w.get("space"),
            "app": (w.get("app") or "").lower(),
        }
        for w in (yabai_json("query", "--windows") or [])
        if (w.get("app") or "").lower() in BROWSER_APPS
    ]


def current_space_index():
    space = yabai_json("query", "--spaces", "--space")
    return space.get("index") if isinstance(space, dict) else None


def _read(path):
    try:
        return json.loads(path.read_text())
    except Exception:
        return None


def _write(path, data):
    try:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data))
    except Exception:
        pass


def _is_real_window(w):
    """AXStandardWindow and not sticky — same test the sketchybar plugins use."""
    return w.get("subrole") == "AXStandardWindow" and not w.get("is-sticky")


def _foreign_windows(index):
    """Real windows on a space that no hook put there — a user moving in."""
    if index is None:
        return []
    windows = yabai_json("query", "--windows", "--space", str(index)) or []
    return [
        w
        for w in windows
        if _is_real_window(w)
        and not (
            (w.get("app") or "").lower() in BROWSER_APPS
            and (is_claude_browser(w.get("pid")) or was_automated(w.get("pid")))
        )
    ]


def scratch_index(create=False):
    """Index of the scratch space, validated. A space the user has moved into
    is handed back (label cleared, state forgotten) and a fresh one created —
    otherwise every browser on the machine would be parked into *their*
    workspace. Space identity is a uuid: indices shift when spaces come or go."""
    state = _read(SCRATCH_STATE)
    all_spaces = spaces()
    if state:
        for space in all_spaces:
            if space.get("uuid") == state.get("uuid"):
                if _foreign_windows(space.get("index")):
                    if (space.get("label") or "") == SCRATCH_LABEL:
                        yabai("space", str(space.get("index")), "--label", "")
                    SCRATCH_STATE.unlink(missing_ok=True)
                    break
                return space.get("index")
        else:
            SCRATCH_STATE.unlink(missing_ok=True)

    # Adopt an existing labelled space only while it is actually free.
    for space in spaces():
        if (space.get("label") or "") == SCRATCH_LABEL and not _foreign_windows(
            space.get("index")
        ):
            _write(SCRATCH_STATE, {"uuid": space.get("uuid"), "created": False})
            return space.get("index")

    if not create:
        return None

    # `space --create` exits 0 even without the scripting addition; the only
    # reliable signal is a new uuid in a fresh query.
    known = {s.get("uuid") for s in spaces()}
    yabai("space", "--create")
    created = [s for s in spaces() if s.get("uuid") not in known]
    if not created:
        return None
    space = created[0]
    yabai("space", str(space.get("index")), "--label", SCRATCH_LABEL)
    _write(SCRATCH_STATE, {"uuid": space.get("uuid"), "created": True})
    return space.get("index")


def ensure_rule(label, app_regex, space):
    """Install (or re-point) a rule sending app_regex windows to `space`.
    Rules store the space by index, and indices shift — so an existing rule
    aiming anywhere else is replaced, not trusted."""
    for rule in yabai_json("rule", "--list") or []:
        if rule.get("label") == label:
            if rule.get("app") == app_regex and rule.get("space") == space:
                return
            yabai("rule", "--remove", label)
            break
    yabai("rule", "--add", f"label={label}", f"app={app_regex}", f"space={space}")


def remove_rule(label):
    yabai("rule", "--remove", label)


def mcp_rule_label():
    return f"{RULE_LABEL_PREFIX}-mcp-{session_pid()}"


def arm_mcp_placement():
    """Scratch space + a one-shot rule, in place before the MCP's browser exists.

    Armed by the pre hook and torn down by the post hook, so the window the MCP
    launches is *born* on the scratch space instead of appearing on the user's
    and being swept afterwards. It is not persistent because MCP_RULE_APP also
    matches the user's own `npm run browser` window: the exposure is one tool
    call, and it is skipped entirely once this session already has a browser —
    which is every call after the first.

    "Already has one" is asked of THIS session, not of Claude in general:
    another session's browser is no reason to leave ours unplaced."""
    session = session_pid()
    if any(is_owned_by(w["pid"], session) for w in browser_windows()):
        return scratch_index()
    index = scratch_index(create=True)
    if index is None:
        return None
    ensure_rule(mcp_rule_label(), MCP_RULE_APP, index)
    return index


def disarm_mcp_placement():
    remove_rule(mcp_rule_label())


def evict_foreign_browsers(scratch):
    """Give back any user window the placement rule captured.

    The one-shot rule cannot tell the MCP's browser from the user's at window
    creation — same build, same app name — so a user window *created during
    the armed seconds* lands on the scratch space (measured 2026-08-23: the
    serve --with-cdp browser, started while a session's first browser_* call
    was in flight). This is the correction: a browser window on the scratch
    space that is not Claude's but has a living owner at its root (the user's
    serve, their terminal) is theirs, and goes back to their home space,
    unfocused. An abandoned agent browser has no living owner and stays put
    for the cleanup to close."""
    target = home_index()
    if target is None:
        target = current_space_index()
    if scratch is None or target is None or target == scratch:
        return
    for window in browser_windows():
        if window["space"] != scratch:
            continue
        pid = window["pid"]
        if is_claude_browser(pid) or not _has_living_owner(pid):
            continue
        yabai("window", str(window["id"]), "--space", str(target))


def sweep_stale_rules():
    """Drop every claude-pw-* rule whose owning session is gone.

    Covers a pre hook whose post never ran, a killed playwright-launch.sh, and
    the persistent rules older revisions of this hook set installed (their
    labels end in a word rather than a pid, so they are always stale)."""
    for rule in yabai_json("rule", "--list") or []:
        label = rule.get("label") or ""
        if not label.startswith(f"{RULE_LABEL_PREFIX}-"):
            continue
        tail = label.rsplit("-", 1)[-1]
        if tail.isdigit() and pid_alive(int(tail)):
            continue
        remove_rule(label)


def remember_home():
    """Record the space the user is on — unless it is the scratch space."""
    space = yabai_json("query", "--spaces", "--space")
    if isinstance(space, dict) and (space.get("label") or "") != SCRATCH_LABEL:
        _write(HOME_STATE, {"uuid": space.get("uuid")})


def home_index():
    state = _read(HOME_STATE)
    if not state:
        return None
    for space in spaces():
        if space.get("uuid") == state.get("uuid"):
            return space.get("index")
    return None


def park(window_id, space):
    yabai("window", str(window_id), "--space", str(space))


def close_window(window):
    """Close the window, then end the process — macOS apps outlive their last
    window, and --close alone leaves a headless browser running."""
    yabai("window", str(window["id"]), "--close")
    pid = window.get("pid")
    if pid:
        try:
            os.kill(pid, signal.SIGTERM)
        except (ProcessLookupError, PermissionError):
            pass


def release_scratch():
    state = _read(SCRATCH_STATE)
    SCRATCH_STATE.unlink(missing_ok=True)
    HOME_STATE.unlink(missing_ok=True)
    if not state or not state.get("created"):
        return
    for space in spaces():
        if space.get("uuid") == state.get("uuid") and not space.get("windows"):
            yabai("space", str(space.get("index")), "--destroy")
            return


# --------------------------------------------------------------------------
# CDP ownership (requirement: never drive a user-started instance unasked)
# --------------------------------------------------------------------------


def cdp_port(project_dir):
    """The --cdp-endpoint port the project's MCP server attaches to, or None.

    None is the normal answer here: this repo's .mcp.json runs the MCP
    --isolated, so the session's browser is its own and no ownership question
    arises. The lookup stays because it is what re-arms the gate the moment
    anyone points .mcp.json at a port again."""
    try:
        config = json.loads((Path(project_dir) / ".mcp.json").read_text())
    except Exception:
        return None
    for server in (config.get("mcpServers") or {}).values():
        for arg in server.get("args") or []:
            match = CDP_ENDPOINT_RE.search(str(arg).lower())
            if match:
                return int(match.group(1))
    return None


def project_cdp_port():
    """The port the PROJECT's own tooling serves CDP on — a different question
    from cdp_port(), which asks what the MCP attaches to. Read from the repo's
    single source of truth (ts/packages/lab/src/ports.ts) so this file never
    becomes a second place the number is written down."""
    env = os.environ.get("PIE_CDP_PORT")
    if env and env.isdigit():
        return int(env)
    # Derived from this file, not from cwd: the launch wrapper is invoked from
    # wherever the agent happens to be standing.
    root = Path(os.environ.get("CLAUDE_PROJECT_DIR") or Path(__file__).resolve().parents[2])
    ports_ts = root / "ts" / "packages" / "lab" / "src" / "ports.ts"
    try:
        match = DEFAULT_CDP_PORT_RE.search(ports_ts.read_text())
    except Exception:
        return None
    return int(match.group(1)) if match else None


def _registry_path(port):
    return STATE_DIR / f"launched-{port}.json"


def register_launch(port, pid):
    _write(_registry_path(port), {"pid": pid, "session": session_pid()})


def registry_entry(port):
    entry = _read(_registry_path(port))
    if entry and pid_alive(entry.get("pid") or 0):
        return entry
    return None


def consent_path(port):
    return STATE_DIR / f"consent-{port}-{session_pid()}"


def agent_owns_port(port):
    """Every listener on `port` was started under agent control: launched via
    the wrapper (registry) or descended from a Claude process. An empty port is
    ownable — the agent will launch its own instance. Argv automation markers
    are deliberately NOT accepted: the user's own Playwright-launched browser
    carries them too, and this gate is what keeps the agent out of it."""
    entry = registry_entry(port)
    for pid in listener_pids(port):
        ancestors = _ancestor_pids(pid)
        if any(_is_claude_process(a) for a in ancestors):
            continue
        if entry and entry.get("pid") in [pid] + ancestors:
            continue
        return False
    return True


# --------------------------------------------------------------------------
# CLI — used by playwright-launch.sh so the shell script stays bash-3.2 trivial
# --------------------------------------------------------------------------


def _cli(argv):
    cmd = argv[0] if argv else ""
    if cmd == "current-space":
        print(current_space_index() or "")
    elif cmd == "ensure-scratch":
        index = scratch_index(create=True)
        if index is None:
            sys.exit(1)
        print(index)
    elif cmd == "rule-add":  # rule-add <label> <app_regex>
        index = scratch_index(create=True)
        if index is None:
            sys.exit(1)
        ensure_rule(argv[1], argv[2], index)
    elif cmd == "rule-del":  # rule-del <label>
        remove_rule(argv[1])
    elif cmd == "list-windows":  # list-windows <app_regex> → ids, comma-separated
        pattern = re.compile(argv[1])
        ids = [
            str(w.get("id"))
            for w in yabai_json("query", "--windows") or []
            if pattern.search(w.get("app") or "")
        ]
        print(",".join(ids))
    elif cmd == "wait-window":
        # wait-window <app_regex> <timeout_s> <exclude_ids_csv> <owner_pid>
        # A window counts only if it did not exist before the launch AND its
        # process descends from the launched pid — a user window matching the
        # same app name must never be picked up here.
        import time

        pattern = re.compile(argv[1])
        deadline = time.time() + float(argv[2])
        exclude = {int(t) for t in (argv[3] if len(argv) > 3 else "").split(",") if t}
        owner = int(argv[4]) if len(argv) > 4 and argv[4] else None
        while time.time() < deadline:
            forget_processes()
            for w in yabai_json("query", "--windows") or []:
                if not (_is_real_window(w) and pattern.search(w.get("app") or "")):
                    continue
                if w.get("id") in exclude:
                    continue
                pid = w.get("pid")
                if owner and not (pid == owner or owner in _ancestor_pids(pid)):
                    continue
                print(f"{w.get('id')} {w.get('space')}")
                return
            time.sleep(0.3)
        sys.exit(1)
    elif cmd == "park":  # park <window_id>
        index = scratch_index(create=True)
        if index is None:
            sys.exit(1)
        park(argv[1], index)
    elif cmd == "focus-space":  # focus-space <index>
        yabai("space", argv[1], "--focus")
    elif cmd == "register-launch":  # register-launch <port> <pid>
        register_launch(int(argv[1]), int(argv[2]))
    elif cmd == "project-cdp-port":  # the port THIS REPO's tooling serves CDP on
        port = project_cdp_port()
        if port is None:
            sys.exit(1)
        print(port)
    elif cmd == "owns-port":  # owns-port [port] — exit 1 if the instance is the user's
        port = int(argv[1]) if len(argv) > 1 else project_cdp_port()
        if port is None:
            sys.exit("no CDP port given and none found in ts/packages/lab/src/ports.ts")
        if agent_owns_port(port) or consent_path(port).exists():
            print(f"ok: the instance on port {port} is agent-started (or consented)")
        else:
            sys.exit(
                f"DENIED: the instance on CDP port {port} was started by the user. "
                "Do not attach to it — by MCP tool, script, or raw CDP. Start your "
                "own via .claude/hooks/playwright-launch.sh, or ask the user first."
            )
    else:
        sys.exit(f"unknown command: {cmd!r}")


if __name__ == "__main__":
    if not yabai_ok():
        sys.exit(0)
    _cli(sys.argv[1:])
