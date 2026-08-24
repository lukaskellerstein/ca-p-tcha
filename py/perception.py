"""OmniParser visual grounding (spec 02 §4 — perception).

A custom control (a bare div, no ARIA) is invisible to the accessibility
snapshot, so the agent cannot ground a coordinate from it. OmniParser reads a
SCREENSHOT and returns the interactive elements it detects, each with a bounding
box — visual perception WITHOUT sending the image to the model (the local model
can't take images through LiteLLM -> LMStudio). The image goes to OmniParser;
the agent gets text.

`parse_screen` attaches to the SAME browser the agent acts on (over CDP), so what
it sees is what PIE will move.

The OmniParser server is vendored in this repo at `py/omniparser/` (a standalone
FastAPI service around Microsoft OmniParser v2). Start it with
`cd py/omniparser && uv sync && uv run server.py` (→ :8500). Overridable via
`PIE_OMNIPARSER_URL`.
"""

import asyncio
import base64
import os

import httpx
from langchain_core.tools import tool
from playwright.async_api import async_playwright

OMNI_URL = os.environ.get("PIE_OMNIPARSER_URL", "http://localhost:8500")
CDP = os.environ.get("PIE_CDP_ENDPOINT", "http://localhost:4709")
LLM_URL = os.environ.get("LITELLM_BASE_URL", "http://localhost:24000/v1")
LLM_KEY = os.environ.get("LITELLM_MASTER_KEY", "sk-litellm-master")
# The model that LOOKS at screenshots, separate from the one that decides.
#
# Perception is where the wall clock goes. Measured on one image question:
# local-31b took 87.6 s, local-4b took 27.2 s for an answer that was no worse
# ("near the top edge of the circle" against "near the top"), and local-2b took
# 18.5 s for a vaguer one. A `/rotate` trial asks three such questions, so this
# choice is worth minutes per trial.
#
# It defaults to the DECISION model, so nothing changes unless somebody sets it
# on purpose: a perception model swapped in quietly would move every rate in the
# survey without appearing in any run record. `provenance.py` records it.
VLM_MODEL = os.environ.get("PIE_VISION_MODEL") or os.environ.get("PIE_AGENT_MODEL", "local-31b")


async def _mounted_page(ctx):
    """The tab the challenge is mounted in, newest first.

    Perception and delivery must agree on ONE tab: the PIE MCP has to move the
    pointer in the very tab this screenshot came from, or the agent reasons
    about one page and acts on another. Both sides used to take "the last tab",
    which is the same answer only while the browser holds exactly one — and a
    tab appearing mid-run silently splits them.

    `window.__pie_target` is the bridge every challenge publishes, so it is the
    honest test of "the challenge is here". The MCP's `activePage()` uses the
    same rule; if you change one, change the other.
    """
    for page in reversed(ctx.pages):
        try:
            # Bounded: a tab mid-navigation can leave `evaluate` pending forever,
            # and probing for the challenge must never wedge a run.
            if await asyncio.wait_for(
                page.evaluate("() => Boolean(window.__pie_target)"), timeout=2.0
            ):
                return page
        except Exception:  # unreachable or too slow: it is not the one
            continue
    return ctx.pages[-1]


async def screenshot_and_viewport() -> tuple[str, int, int]:
    """Base64 PNG of the active page, plus its CSS viewport size. OmniParser's
    normalised bbox times the CSS viewport gives CSS-pixel coordinates directly
    (fraction-of-image == fraction-of-viewport), which is what PIE consumes."""
    async with async_playwright() as p:
        browser = await p.chromium.connect_over_cdp(CDP)
        try:
            ctx = browser.contexts[0]
            page = await _mounted_page(ctx)
            png = await page.screenshot()
            size = await page.evaluate("() => ({ w: window.innerWidth, h: window.innerHeight })")
        finally:
            await browser.close()
    return base64.b64encode(png).decode(), int(size["w"]), int(size["h"])


async def parse_elements() -> list[dict]:
    """Raw OmniParser elements for the current screen, with pixel boxes added."""
    b64, vw, vh = await screenshot_and_viewport()
    async with httpx.AsyncClient(timeout=180) as client:
        resp = await client.post(f"{OMNI_URL}/parse", json={"base64_image": b64})
        resp.raise_for_status()
        items = resp.json().get("parsed_content_list", [])
    out = []
    for i, it in enumerate(items):
        x0, y0, x1, y1 = it["bbox"]
        px = (round(x0 * vw), round(y0 * vh), round(x1 * vw), round(y1 * vh))
        out.append(
            {
                "id": i,
                "type": it.get("type"),
                "interactive": bool(it.get("interactivity")),
                "content": str(it.get("content", "")).replace("\n", " ").strip(),
                "box": px,
                "center": (round((px[0] + px[2]) / 2), round((px[1] + px[3]) / 2)),
            }
        )
    return out


def format_elements(elements: list[dict]) -> str:
    lines = []
    for e in elements:
        b = e["box"]
        c = e["center"]
        tag = "interactive" if e["interactive"] else "static"
        lines.append(
            f'[{e["id"]}] {e["type"]} {tag} "{e["content"][:60]}" '
            f"box=({b[0]},{b[1]})-({b[2]},{b[3]}) center=({c[0]},{c[1]})"
        )
    return "\n".join(lines) if lines else "OmniParser detected no elements."


@tool
async def parse_screen() -> str:
    """Perceive the current screen with OmniParser. Returns the UI elements it
    detects, each with a PIXEL bounding box and centre in viewport CSS pixels —
    use a centre as coordinates for pie_click / pie_drag. Call this to SEE the
    page when the accessibility snapshot does not expose an element."""
    return format_elements(await parse_elements())


async def visual_query_raw(question: str) -> str:
    """Send the current screenshot + a question to the vision model and return
    its text answer. The image goes to the VLM as a USER message here — NOT into
    the agent's own message stream, which the local model rejects for tool
    results. The agent only ever sees text."""
    b64, _vw, _vh = await screenshot_and_viewport()
    body = {
        "model": VLM_MODEL,
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": question},
                    {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{b64}"}},
                ],
            }
        ],
        "max_tokens": 1200,
        "temperature": 0,
    }
    async with httpx.AsyncClient(timeout=600) as client:
        resp = await client.post(
            f"{LLM_URL}/chat/completions",
            headers={"Authorization": f"Bearer {LLM_KEY}"},
            json=body,
        )
        resp.raise_for_status()
        msg = resp.json()["choices"][0]["message"]
    return msg.get("content") or msg.get("reasoning_content") or "(the vision model returned nothing)"


@tool
async def visual_query(question: str) -> str:
    """Ask a question about what is on the screen and get a text answer from a
    vision model that looks at a screenshot. Use this for visual cues the element
    list cannot capture — colours, borders (dashed vs solid), highlights, which
    items match a shown pattern. Combine with parse_screen, which gives the
    coordinates. Note: the vision model can misjudge exact positions, so use it to
    decide WHICH element, and parse_screen to decide WHERE it is."""
    return await visual_query_raw(question)
