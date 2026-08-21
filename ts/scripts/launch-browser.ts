/**
 * Launch a shared Chromium with a CDP endpoint on :4709 (spec 02 §3).
 *
 * Experiment 02 needs ONE browser that both MCP servers attach to: Playwright
 * MCP (`--cdp-endpoint`) for perception, and the PIE MCP server (connectOverCDP)
 * for human-like delivery. This starts that browser. The orchestrator navigates
 * it via the PIE MCP `reset_target` tool, so here it just opens about:blank and
 * stays alive.
 *
 *   PIE_CDP_PORT  (default 4709)   the DevTools port both servers connect to
 *   PIE_HEADLESS  (default 1)      set 0 to watch the agent work
 *
 * Run from the repo root: `npx tsx ts/scripts/launch-browser.ts`.
 */

import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CDP_PORT } from '@pie/lab/ports';
import { chromium } from 'playwright';

const PORT = Number(process.env.PIE_CDP_PORT ?? DEFAULT_CDP_PORT);
const HEADLESS = process.env.PIE_HEADLESS !== '0';
const userDataDir = mkdtempSync(join(tmpdir(), 'pie-chrome-'));

const args = [
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${userDataDir}`,
  '--no-first-run',
  '--no-default-browser-check',
  'about:blank',
];
// Optional larger window (PIE_WINDOW=1400,1000). Off by default — a bigger
// viewport did not help OmniParser read the tiles' dashed borders and it widened
// the slider track enough that the agent under-shot it.
if (process.env.PIE_WINDOW) args.splice(2, 0, `--window-size=${process.env.PIE_WINDOW}`);
if (HEADLESS) args.unshift('--headless=new');

const child = spawn(chromium.executablePath(), args, { stdio: 'inherit' });
console.error(`[launch-browser] Chromium on CDP :${PORT} (headless=${HEADLESS}). Ctrl+C to stop.`);

const stop = () => child.kill();
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
child.on('exit', (code) => process.exit(code ?? 0));
