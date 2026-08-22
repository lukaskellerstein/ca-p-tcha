/**
 * Launch a shared Chromium with a CDP endpoint on :4709 (spec 02 §3).
 *
 * Experiment 02 needs ONE browser that both MCP servers attach to: Playwright
 * MCP (`--cdp-endpoint`) for perception, and the PIE MCP server (connectOverCDP)
 * for human-like delivery. This starts that browser. The orchestrator navigates
 * it via the PIE MCP `reset_target` tool, so here it just opens about:blank and
 * stays alive.
 *
 * ONE browser is also why it does not simply spawn: if something is already on
 * the port this adopts it rather than starting a rival Chromium that cannot
 * bind and quietly listens on `[::1]` instead. `@pie/lab/browser` has the whole
 * argument, and the same helper backs `npm run serve -- --with-cdp`.
 *
 *   PIE_CDP_PORT  (default 4709)   the DevTools port both servers connect to
 *   PIE_HEADLESS  (default 1)      set 0 to watch the agent work
 *
 * Run from the repo root: `npx tsx ts/scripts/launch-browser.ts`.
 */

import { ensureCdpBrowser } from '@pie/lab/browser';
import { DEFAULT_CDP_PORT } from '@pie/lab/ports';

const PORT = Number(process.env.PIE_CDP_PORT ?? DEFAULT_CDP_PORT);
const HEADLESS = process.env.PIE_HEADLESS !== '0';

const { status, endpoint, child } = await ensureCdpBrowser({
  port: PORT,
  url: 'about:blank',
  headless: HEADLESS,
  // Started for an agent run, so it is disposable and automation may do what it
  // likes with the window. The counterpart is `serve --with-cdp`, which marks
  // its browser `human` (`@pie/lab/browser`).
  owner: 'agent',
  // Optional larger window (PIE_WINDOW=1400,1000). Off by default — a bigger
  // viewport did not help OmniParser read the tiles' dashed borders and it
  // widened the slider track enough that the agent under-shot it.
  windowSize: process.env.PIE_WINDOW,
});

if (!child) {
  // Nothing to own and nothing to wait for: the browser this run needs is
  // already there, and a second process pretending to hold it would only be
  // something else to kill. Exit, rather than block on a lie.
  console.error(
    `[launch-browser] a browser is already on ${endpoint} (${status}) — using it, nothing started.`,
  );
  process.exit(0);
}

console.error(`[launch-browser] Chromium on CDP :${PORT} (headless=${HEADLESS}). Ctrl+C to stop.`);
const stop = () => child.kill();
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
child.on('exit', (code) => process.exit(code ?? 0));
