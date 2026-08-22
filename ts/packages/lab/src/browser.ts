/**
 * The shared CDP browser's lifetime — probe, adopt, or launch.
 *
 * This was four lines of `spawn` in two scripts, and both carried the same
 * hole. A Chromium whose last tab closes does not exit on macOS: it stays
 * alive, windowless, still LISTENing on the DevTools port. In that state
 * `connectOverCDP` fails outright — `Browser context management is not
 * supported`, because Playwright has no target to bind a context to — so every
 * later run silently falls back to a browser of its own. Nothing reports it
 * either: the process never exits, so a `child.on('exit')` warning never fires.
 *
 * Restarting does not recover it. A second Chromium cannot bind the port on
 * IPv4 (`bind() failed: Address already in use`, to a stderr nobody reads) but
 * *does* bind `[::1]:<port>`, so `http://localhost:<port>` afterwards resolves
 * to whichever of the two the resolver prefers and a run can land in the
 * invisible one. Every request here goes to `127.0.0.1` for that reason: the
 * question "is a browser already holding this port" must have one answer.
 *
 * Hence the order: probe, adopt what is there — opening a window if the browser
 * has none left — and launch only when nothing answers.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

/** A browser that is up answers in milliseconds; a dead port never answers. */
const PROBE_TIMEOUT_MS = 1000;

/** Chromium opens its port in a second or two, and rather more when cold. */
const DEFAULT_STARTUP_TIMEOUT_MS = 30_000;

/** Between polls while waiting for a launched browser to answer. */
const POLL_INTERVAL_MS = 150;

export type CdpBrowserStatus =
  /** Nothing was on the port, so this call started Chromium. */
  | 'launched'
  /** A browser was there with no tabs left; a window was opened in it. */
  | 'reopened'
  /** A browser with at least one tab was already there; it was raised. */
  | 'ready';

export type EnsureCdpBrowserOptions = {
  /** DevTools port to probe, and to launch on when nothing answers. */
  port: number;
  /** Where a launched or reopened tab lands. */
  url: string;
  /** `--window-size` value, e.g. `1280,900`. Chromium's own default when unset. */
  windowSize?: string;
  /** Only consulted when launching. Default false — the point is to watch it. */
  headless?: boolean;
  /** How long to wait for a launched browser to answer on the port. */
  startupTimeoutMs?: number;
};

export type EnsureCdpBrowserResult = {
  status: CdpBrowserStatus;
  endpoint: string;
  /**
   * The process, and only when THIS call launched it.
   *
   * Null for an adopted browser, deliberately: a caller kills what it started
   * and nothing else. Tearing down a browser someone else owns — the exp02
   * session, another server — as a side effect of shutting down is the mirror
   * image of the bug this module exists to fix.
   */
  child: ChildProcess | null;
};

/**
 * The DevTools endpoint for a port, always on the literal loopback address.
 *
 * Not `localhost`: it can resolve to `::1`, while Chromium binds `127.0.0.1`.
 * A probe that asks the wrong stack reports "no browser here" and launches a
 * second one — see the module comment for what that costs.
 */
export function cdpEndpoint(port: number): string {
  return `http://127.0.0.1:${port}`;
}

/** One DevTools HTTP call. Null for anything that is not a 2xx answer. */
async function call(
  endpoint: string,
  path: string,
  method: 'GET' | 'PUT' = 'GET',
): Promise<Response | null> {
  try {
    const res = await fetch(`${endpoint}${path}`, {
      method,
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    return res.ok ? res : null;
  } catch {
    // Connection refused, or nothing answered in time. Both mean "not there".
    return null;
  }
}

/** Is a DevTools endpoint answering on this port at all? */
export async function cdpBrowserIsUp(endpoint: string): Promise<boolean> {
  return (await call(endpoint, '/json/version')) !== null;
}

type DevtoolsTarget = { id: string; type: string; url: string };

/**
 * The browser's open tabs.
 *
 * Filtered to `page`, because the other target types are not windows: a live
 * browser with only `browser_ui` and `service_worker` targets is exactly the
 * windowless state this module detects.
 */
async function pageTargets(endpoint: string): Promise<DevtoolsTarget[]> {
  const res = await call(endpoint, '/json/list');
  if (!res) return [];
  const targets = (await res.json()) as DevtoolsTarget[];
  return targets.filter((t) => t.type === 'page');
}

/**
 * Open a tab — and on a browser with no windows left, a window with it.
 *
 * `PUT`, not `GET`: Chromium 111 made `/json/new` a PUT and answers 405 to a
 * GET, so this endpoint could not be opened by a stray `<img src>` from inside
 * a page. Everything after the `?` is taken as the URL verbatim, which is why
 * it is not encoded.
 */
async function openTab(endpoint: string, url: string): Promise<boolean> {
  return (await call(endpoint, `/json/new?${url}`, 'PUT')) !== null;
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

/**
 * Start Chromium on `port` and wait until it actually answers there.
 *
 * The wait is the point. Spawning and returning immediately leaves a window in
 * which the endpoint does not exist yet, and a run started in that window
 * connects to nothing and opens a browser of its own — the same silent
 * downgrade, just with a shorter fuse.
 *
 * Its own throwaway user-data-dir, so it never touches a real Chrome profile.
 */
async function launch(opts: EnsureCdpBrowserOptions, endpoint: string): Promise<ChildProcess> {
  const args = [
    `--remote-debugging-port=${opts.port}`,
    `--user-data-dir=${mkdtempSync(join(tmpdir(), 'pie-chrome-'))}`,
    '--no-first-run',
    '--no-default-browser-check',
  ];
  if (opts.headless) args.unshift('--headless=new');
  if (opts.windowSize) args.push(`--window-size=${opts.windowSize}`);
  args.push(opts.url);

  const child = spawn(chromium.executablePath(), args, { stdio: 'ignore' });

  const deadline = Date.now() + (opts.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS);
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`chromium exited with ${child.exitCode} before opening CDP :${opts.port}`);
    }
    if (await cdpBrowserIsUp(endpoint)) return child;
    await sleep(POLL_INTERVAL_MS);
  }
  child.kill();
  throw new Error(`chromium did not open CDP :${opts.port} within the timeout`);
}

/**
 * Make sure a CDP-reachable browser with at least one window is on `port`.
 *
 * Idempotent, and safe to call at any time — which is what makes "reopen the
 * browser" a thing a running server can offer rather than a reason to restart.
 */
export async function ensureCdpBrowser(
  opts: EnsureCdpBrowserOptions,
): Promise<EnsureCdpBrowserResult> {
  const endpoint = cdpEndpoint(opts.port);

  if (await cdpBrowserIsUp(endpoint)) {
    const pages = await pageTargets(endpoint);
    if (pages.length > 0) {
      // Best effort, and never fatal: raising a window is a courtesy, whereas
      // reporting that the browser is there is the answer the caller needs.
      await call(endpoint, `/json/activate/${pages[0].id}`);
      return { status: 'ready', endpoint, child: null };
    }
    if (!(await openTab(endpoint, opts.url))) {
      throw new Error(
        `a browser is holding CDP :${opts.port} but would not open a tab. ` +
          'Quit that Chromium and try again.',
      );
    }
    return { status: 'reopened', endpoint, child: null };
  }

  return { status: 'launched', endpoint, child: await launch(opts, endpoint) };
}
