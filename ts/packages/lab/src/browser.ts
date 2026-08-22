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
  /** A browser with at least one tab was already there. */
  | 'ready';

/**
 * Who asked for this browser (spec 03; raised from use).
 *
 * It decides one thing — the profile directory's name — and that is enough,
 * because the profile path is on the process command line where any window
 * manager or hook can read it:
 *
 *   pie-chrome-human-XXXX    a person ran `npm run serve -- --with-cdp`, or
 *                            pressed `b`. THEIR window. An agent may drive a tab
 *                            in it when they press a run button, but nothing
 *                            should move, resize, re-workspace or close it.
 *   pie-chrome-agent-XXXX    `npm run browser`, or a run that had to start one.
 *                            Disposable, and fair game for automation.
 *
 * Before this, both were `pie-chrome-*` and indistinguishable, so tooling that
 * corrals "playwright browsers" swept up the window a person was working in.
 * Adopting is unaffected and stays deliberate: whoever gets to the port first
 * owns the profile name, and everyone after adopts what is already there.
 */
export type CdpBrowserOwner = 'human' | 'agent';

export type EnsureCdpBrowserOptions = {
  /** DevTools port to probe, and to launch on when nothing answers. */
  port: number;
  /**
   * Who this browser belongs to, when this call is the one that launches it.
   * Defaults to `agent`: an unattributed browser is the disposable kind.
   */
  owner?: CdpBrowserOwner;
  /** Where a launched or reopened tab lands. */
  url: string;
  /** `--window-size` value, e.g. `1280,900`. Chromium's own default when unset. */
  windowSize?: string;
  /** Only consulted when launching. Default false — the point is to watch it. */
  headless?: boolean;
  /**
   * Bring an already-running browser's window to the front. Default **false**.
   *
   * It defaults to off because on macOS raising a window is not a local act.
   * The browser usually sits on its own Mission Control space — a window
   * manager parks it there deliberately — and `Target.activateTarget` raises it
   * by *switching the desktop to that space*, carrying the person with it. Doing
   * that on every `npm run browser`, every `serve --with-cdp` and every run
   * means the screen is yanked out from under someone who was typing, over and
   * over. (Playwright's own `bringToFront()` has the same effect; mac-setup's
   * `projects/claude-code.md` documents it.)
   *
   * So raising is now something a person asks for explicitly — pressing `b` —
   * and never something that happens because a program wanted to be helpful.
   * Diagnosis credit: a parallel session tracing exactly this complaint.
   */
  raise?: boolean;
  /** How long to wait for a launched browser to answer on the port. */
  startupTimeoutMs?: number;
};

export type EnsureCdpBrowserResult = {
  status: CdpBrowserStatus;
  endpoint: string;
  /**
   * Who owns the browser now on the port.
   *
   * `null` when this call adopted one it did not start: the owner is whoever
   * launched it, and this process has no way to know — and no business
   * guessing, since the answer decides whether a window may be touched.
   */
  owner: CdpBrowserOwner | null;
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
    `--user-data-dir=${mkdtempSync(join(tmpdir(), `pie-chrome-${opts.owner ?? 'agent'}-`))}`,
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
      // Only when asked. See `raise` — on macOS this switches Mission Control
      // spaces, so an unasked-for "courtesy" drags the whole desktop away from
      // whatever the person was doing. Best effort and never fatal either way:
      // reporting that the browser is there is the answer the caller needs.
      if (opts.raise) await call(endpoint, `/json/activate/${pages[0].id}`);
      return { status: 'ready', endpoint, owner: null, child: null };
    }
    if (!(await openTab(endpoint, opts.url))) {
      throw new Error(
        `a browser is holding CDP :${opts.port} but would not open a tab. ` +
          'Quit that Chromium and try again.',
      );
    }
    return { status: 'reopened', endpoint, owner: null, child: null };
  }

  return {
    status: 'launched',
    endpoint,
    owner: opts.owner ?? 'agent',
    child: await launch(opts, endpoint),
  };
}
