"""MCP server wiring (spec 02 §3, §4).

Two stdio MCP servers, both attaching to the SAME browser on :4709:
  - Playwright MCP  — the agent's eyes (perception + navigation).
  - PIE MCP         — human-like action (pie_*), plus the orchestrator-only
                      read/control tools.

The PIE server is this repo's own @pie/mcp, run through `tsx` from the repo root
so it resolves the workspace packages.
"""

import os
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
PIE_SERVER = REPO_ROOT / "ts" / "packages" / "pie-mcp" / "src" / "server.ts"


def cdp_endpoint() -> str:
    return os.environ.get("PIE_CDP_ENDPOINT", "http://localhost:4709")


def server_config(extra_env: dict | None = None) -> dict:
    """The MultiServerMCPClient config for both servers.

    `extra_env` reaches the PIE server only. The orchestrator uses it to pass the
    run id and the delivery seed, which is what ties a trial record to the
    gesture traces the server writes for that run (spec 02 §7.3).
    """
    pie_env = dict(os.environ)
    pie_env.update(extra_env or {})
    return {
        "playwright": {
            "command": "npx",
            "args": ["@playwright/mcp@latest", f"--cdp-endpoint={cdp_endpoint()}"],
            "transport": "stdio",
            "cwd": str(REPO_ROOT / "ts"),
        },
        "pie": {
            "command": "npx",
            "args": ["tsx", str(PIE_SERVER)],
            "transport": "stdio",
            # cwd = ts/ so `npx` resolves tsx from ts/node_modules (the workspace
            # root lives in ts/). The server path itself is absolute.
            "cwd": str(REPO_ROOT / "ts"),
            # Pass the whole environment so the server sees PIE_TARGET, the CDP
            # endpoint, the profile path, PATH (for tsx), etc.
            "env": pie_env,
        },
    }
