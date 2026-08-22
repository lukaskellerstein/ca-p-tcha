/**
 * The shared CDP browser's lifetime.
 *
 * What is pinned here is one failure and its way out: a Chromium whose last tab
 * closes does not exit, it stays on the port with no windows at all — and from
 * there no run and no restart can get the browser back. The `reopened` case is
 * the recovery `serve.ts` offers on a keypress.
 *
 * These run headless, and the worst of the failure only bites a HEADED browser,
 * so it is recorded here rather than asserted. Measured on Chrome for Testing
 * 151: a headed browser that has served a run and then loses its last tab
 * refuses `connectOverCDP` outright — `Protocol error
 * (Browser.setDownloadBehavior): Browser context management is not supported` —
 * while a `--headless=new` one keeps accepting connections. That asymmetry is
 * why the state is easy to miss in a test suite and total in front of a user.
 * What both modes share is what is asserted below: zero windows, process alive,
 * and one call gets a window back in the same process.
 */

import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { ChildProcess } from 'node:child_process';
import { chromium } from 'playwright';
import { afterAll, describe, expect, it } from 'vitest';
import { cdpBrowserIsUp, cdpEndpoint, ensureCdpBrowser } from '@pie/lab/browser';

/**
 * A port nothing is listening on.
 *
 * Not the repo's own 4708/4709: a developer with `npm run serve -- --with-cdp`
 * up would otherwise have their browser adopted by the suite — and, in the last
 * test, its tabs closed.
 */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

/**
 * Open tabs, straight from DevTools rather than through Playwright.
 *
 * Deliberately not `browser.contexts()`: the whole point of the last test is a
 * browser Playwright may not be able to attach to, so the check that it has no
 * windows must not go through Playwright to find out.
 */
async function pageTargetCount(port: number): Promise<number> {
  const res = await fetch(`${cdpEndpoint(port)}/json/list`);
  const targets = (await res.json()) as { type: string }[];
  return targets.filter((t) => t.type === 'page').length;
}

describe('ensureCdpBrowser', () => {
  let port = 0;
  let child: ChildProcess | null = null;

  afterAll(() => {
    child?.kill();
  });

  it('launches one when nothing answers on the port, and waits until it does', async () => {
    port = await freePort();
    expect(await cdpBrowserIsUp(cdpEndpoint(port))).toBe(false);

    const result = await ensureCdpBrowser({ port, url: 'about:blank', headless: true });
    child = result.child;

    expect(result.status).toBe('launched');
    expect(result.child).not.toBeNull();
    // Returning before the endpoint answers is the same silent downgrade with a
    // shorter fuse: a run in that window connects to nothing.
    expect(await cdpBrowserIsUp(result.endpoint)).toBe(true);
  });

  it('adopts a browser that is already there rather than starting a rival', async () => {
    const result = await ensureCdpBrowser({ port, url: 'about:blank', headless: true });

    expect(result.status).toBe('ready');
    // Null is the promise that a shutdown will not kill a browser this call did
    // not start — the exp02 session, or another server's.
    expect(result.child).toBeNull();
  });

  it('reopens a window on a browser whose last tab was closed', async () => {
    const browser = await chromium.connectOverCDP(cdpEndpoint(port));
    for (const page of browser.contexts().flatMap((c) => c.pages())) await page.close();

    // The state itself, asserted rather than described: no windows left, and
    // the process still holding the port regardless.
    expect(await pageTargetCount(port)).toBe(0);
    expect(await cdpBrowserIsUp(cdpEndpoint(port))).toBe(true);

    const result = await ensureCdpBrowser({ port, url: 'about:blank', headless: true });
    expect(result.status).toBe('reopened');
    // The same process: recovery must not leave a second Chromium on the port.
    expect(result.child).toBeNull();
    expect(await pageTargetCount(port)).toBe(1);

    const recovered = await chromium.connectOverCDP(cdpEndpoint(port));
    expect(recovered.contexts()[0].pages()).toHaveLength(1);
  });
});
