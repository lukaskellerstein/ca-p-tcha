/**
 * The on-demand delivery path behind the challenge pages' agent buttons.
 *
 * These are not measurements — the plan is the oracle's, so perception never
 * happens and no rate is being estimated. What they pin is the machinery and one
 * genuine property of each detector:
 *
 *   - the negative control MUST be flagged, on every target. A pipeline that
 *     cannot catch a straight line at constant velocity makes every reassuring
 *     number it ever produces worthless (§5c), so this is the assertion that
 *     gives the others meaning;
 *   - the slider detector fails OPEN below its 8-sample floor, and that is
 *     asserted rather than fixed, because it is a finding about detector design
 *     and changing the target to hide it would delete the finding.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ARMS, isArm, runControlTrial, type Arm } from '@pie/lab';
import { seedFrom } from '@pie/core';
import type { CalibratedProfile } from '@pie/core';

const PROFILE: CalibratedProfile = JSON.parse(
  readFileSync('../data/profiles/ref-synthetic-0001.calibrated.json', 'utf8'),
);

let server: ChildProcess;
let BASE_URL: string;

async function startTargetServer(timeoutMs = 30_000): Promise<void> {
  const proc = spawn('npx', ['tsx', 'scripts/serve.ts'], {
    env: { ...process.env, PIE_PORT: '0', PIE_CONTROL: '0' },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  server = proc;
  BASE_URL = await new Promise<string>((resolvePort, reject) => {
    let buffered = '';
    const timer = setTimeout(() => reject(new Error('serve.ts never reported a port')), timeoutMs);
    proc.stdout?.on('data', (chunk: Buffer) => {
      buffered += chunk.toString();
      const m = buffered.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolvePort(`http://localhost:${m[1]}`);
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`serve.ts exited with ${code} before reporting a port`));
    });
  });
}

beforeAll(async () => {
  await startTargetServer();
});

afterAll(() => {
  server?.kill();
});

/**
 * One run, with the seed pinned so a failure is reproducible.
 *
 * `attachToShared: false` matters: if a developer happens to have
 * `npm run browser` up, attaching would run the assertions inside their session
 * at their window size, and the tiles plan does not fit a small window.
 */
function run(arm: Arm, target: string) {
  return runControlTrial({
    arm,
    target,
    profile: PROFILE,
    baseUrl: BASE_URL,
    // A driver seed is hex, not a label — `seedFrom` is what turns one into the
    // other, and it is deterministic, so a failure here reruns identically.
    seed: seedFrom(`control-e2e-${arm}-${target}`, 0),
    attachToShared: false,
    headless: true,
  });
}

describe('arm validation', () => {
  it('accepts exactly the three arms py/tools.py defines', () => {
    expect([...ARMS]).toEqual(['pie', 'robotic-line', 'robotic-pw']);
  });

  it('rejects anything else, rather than falling back to a default arm', () => {
    // A silent fallback would report an arm that never ran.
    expect(isArm('pie')).toBe(true);
    expect(isArm('robotic')).toBe(false);
    expect(isArm(undefined)).toBe(false);
  });
});

describe.each(['slider', 'tiles'])('negative control on %s', (target) => {
  it('flags the straight-line arm', async () => {
    const result = await run('robotic-line', target);
    // It reaches the answer — the control is about *motion*, not competence.
    expect(result.answered).toBe(true);
    expect(result.flagged).toBe(true);
    expect(result.solved).toBe(false);
    expect(result.score).toBeGreaterThan(0.25);
  });

  it('does not flag a fresh draw from the fitted profile', async () => {
    const result = await run('pie', target);
    expect(result.answered).toBe(true);
    expect(result.flagged).toBe(false);
  });

  it('delivers more pointer samples through PIE than through a straight line', async () => {
    // Sequential, not Promise.all: two concurrent runs would be two browsers
    // racing on one target, and a flaky assertion is worse than a slow one.
    const pie = await run('pie', target);
    const line = await run('robotic-line', target);
    const seen = (r: Awaited<ReturnType<typeof run>>) =>
      r.gestures.reduce((n, g) => n + g.delivered, 0);
    expect(seen(pie)).toBeGreaterThan(seen(line));
  });
});

describe('planning a puzzle drag from a stale piece position', () => {
  /**
   * The silent failure this makes loud.
   *
   * The puzzle page derives its own grab offset from where the handle is when
   * the pointer goes down, so a plan built against a *different* handle
   * position disagrees with the page by that difference and the piece lands at
   * `notchX - staleX` rather than at `notchX`. After a successful run the piece
   * is sitting at the notch, `staleX == notchX`, and the next plan would drive
   * the handle to exactly 0 — the left stop, `answered: false`.
   *
   * That miss is indistinguishable, in the result, from a motor model that
   * cannot aim: same `final_error_px`, same flag, no mention anywhere that the
   * drag was aimed relative to a position the page had already left. So the
   * adapter refuses instead, and says what it would have done.
   */
  it('refuses, naming where the drag would have landed', async () => {
    const { chromium: cr } = await import('playwright');
    const { createAdapter } = await import('@pie/lab');
    const browser = await cr.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } } as never);
      const adapter = createAdapter('puzzle', { baseUrl: BASE_URL });
      await adapter.mount(page);

      const geometry = () =>
        page.evaluate(() => {
          const h = document.querySelector('#piece-handle') as HTMLElement;
          const t = document.querySelector('#piece-track') as HTMLElement;
          return {
            handleX: h.getBoundingClientRect().left - t.getBoundingClientRect().left,
            notchX: Number(t.getAttribute('data-notch-x')),
          };
        });

      // A fresh page plans fine — this is the precondition holding.
      await expect(adapter.plan(page)).resolves.toBeInstanceOf(Array);

      // Now leave the piece where a finished run leaves it, driven through the
      // page's own handlers rather than by assigning to its state.
      const { notchX } = await geometry();
      const box = (await page.locator('#piece-handle').boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + notchX, box.y + box.height / 2, { steps: 12 });
      await page.mouse.up();
      expect((await geometry()).handleX).toBeGreaterThan(20);

      await expect(adapter.plan(page)).rejects.toThrow(/not at the start/);

      // And a reset puts it back, observably, before anything measures it.
      expect(adapter.reset, 'the puzzle adapter must implement reset').toBeDefined();
      await adapter.reset?.(page);
      expect((await geometry()).handleX).toBeLessThanOrEqual(2);
      await expect(adapter.plan(page)).resolves.toBeInstanceOf(Array);
    } finally {
      await browser.close();
    }
  });
});

describe('driving the caller’s own tab', () => {
  /**
   * The behaviour behind `npm run serve -- --with-cdp`: a run started from a page
   * takes over that page, rather than opening a second window beside it. Worth a
   * browser of its own in the test because it is the one property that cannot be
   * checked without a real CDP endpoint.
   *
   * The port is whatever the OS hands out (`--remote-debugging-port=0`), read
   * back from Chromium's own `DevToolsActivePort` file. A pinned number looks
   * tidier and is a trap: anything else already listening there — a stray
   * `npm run browser`, a previous run's leftover — is silently connected to
   * instead, and the suite then asserts against a browser that never had the
   * test's page in it. That failure reads as "attach is broken" when nothing is.
   */
  let cdpEndpoint: string;
  let proc: ChildProcess;
  let cdpBrowser: Browser;

  beforeAll(async () => {
    const userDataDir = mkdtempSync(join(tmpdir(), 'pie-control-spec-'));
    proc = spawn(
      chromium.executablePath(),
      [
        '--headless=new',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        'about:blank',
      ],
      { stdio: 'ignore' },
    );

    // Chromium writes the port it actually bound on line 1 of this file.
    const portFile = join(userDataDir, 'DevToolsActivePort');
    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        const port = readFileSync(portFile, 'utf8').split('\n')[0].trim();
        if (port) {
          cdpEndpoint = `http://localhost:${port}`;
          cdpBrowser = await chromium.connectOverCDP(cdpEndpoint);
          break;
        }
      } catch (err) {
        if (Date.now() > deadline) throw err;
      }
      if (Date.now() > deadline) throw new Error('chromium never reported a DevTools port');
      await new Promise((r) => setTimeout(r, 250));
    }
  }, 60_000);

  afterAll(async () => {
    await cdpBrowser?.close().catch(() => {});
    proc?.kill();
  });

  it('drives the tab that asked, and opens no new one', async () => {
    const context = cdpBrowser.contexts()[0];
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${BASE_URL}/target/`, { waitUntil: 'domcontentloaded' });

    // Stand in for the panel, which does not render under PIE_CONTROL=0.
    const clientId = 'control-spec-client';
    await page.evaluate((id) => {
      window.__pie_client_id = id;
    }, clientId);

    const before = context.pages().length;
    const result = await runControlTrial({
      arm: 'pie',
      target: 'slider',
      profile: PROFILE,
      baseUrl: BASE_URL,
      seed: seedFrom('control-attach', 0),
      cdpEndpoint,
      attachToPageId: clientId,
    });

    expect(result.page).toBe('attached');
    expect(result.browser).toBe('shared-cdp');
    expect(context.pages().length).toBe(before);
    expect(page.isClosed()).toBe(false);
    // It really drove *this* page: the handle moved.
    expect(await page.evaluate(() => window.__pie_target?.getState().solved)).toBe(true);
    await page.close();
  });

  it('falls back to its own tab when the client id matches nothing', async () => {
    const result = await runControlTrial({
      arm: 'pie',
      target: 'slider',
      profile: PROFILE,
      baseUrl: BASE_URL,
      seed: seedFrom('control-attach-miss', 0),
      cdpEndpoint,
      attachToPageId: 'no-such-client',
    });
    // A stale id must not become a silent no-op or an error; the run still runs.
    expect(result.page).toBe('new-tab');
    expect(result.answered).toBe(true);
  });

  it('leaves the shared browser a window instead of closing its last tab', async () => {
    const context = cdpBrowser.contexts()[0];
    for (const page of context.pages()) await page.close();
    expect(context.pages()).toHaveLength(0);

    const result = await runControlTrial({
      arm: 'pie',
      target: 'slider',
      profile: PROFILE,
      baseUrl: BASE_URL,
      seed: seedFrom('control-last-tab', 0),
      cdpEndpoint,
      attachToPageId: 'no-such-client',
    });

    expect(result.page).toBe('new-tab');
    // The tab it opened is still open. A Chromium that loses its last tab does
    // not exit — it keeps running windowless, still holding the CDP port, with
    // nothing on screen to get it back. Pressing a run button must not be able
    // to do that to the browser you are watching.
    expect(context.pages().length).toBeGreaterThanOrEqual(1);
  });
});

describe("Playwright's native input", () => {
  it('is scored and flagged by the tiles detector', async () => {
    const result = await run('robotic-pw', 'tiles');
    expect(result.flagged).toBe(true);
    expect(result.verdict).not.toBe('undetermined');
  });

  it('slips past the slider detector unscored — it fails open below 8 samples', async () => {
    const result = await run('robotic-pw', 'slider');
    const seen = result.gestures.reduce((n, g) => n + g.delivered, 0);

    // The mechanism: apps/target-slider/src/detector.ts returns null features
    // below 8 samples, so evaluate() falls through to IDLE_STATE.
    expect(seen).toBeLessThan(8);
    expect(result.verdict).toBe('undetermined');
    expect(result.score).toBeNull();

    // And this is the part worth staring at: `flagged` is false because nothing
    // was judged, not because the motion looked human. Asserted so that a change
    // to the detector's floor shows up here as a deliberate decision.
    expect(result.flagged).toBe(false);
    expect(result.answered).toBe(true);
  });
});
