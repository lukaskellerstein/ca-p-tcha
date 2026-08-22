/**
 * Phase 2 DoD (spec 02 §5, §10): the PIE MCP delivery layer turns a coordinate
 * decision into human-like motion and round-trips within Experiment 01's
 * delivery tolerance. Driven through @pie/mcp's `deliver()` — the same function
 * the MCP tools call — against the local slider target, so this exercises the
 * real path minus only the stdio transport.
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { CalibratedProfile, Point } from '@pie/core';
import { seedFrom } from '@pie/core';
import { createAdapter, DELIVERY_TOLERANCE, linearConstantVelocity, PIEDriver } from '@pie/lab';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deliver, readTargetState } from '../src/delivery.js';

const PROFILE: CalibratedProfile = JSON.parse(
  readFileSync('../data/profiles/ref-synthetic-0001.calibrated.json', 'utf8'),
);

let server: ChildProcess;
let browser: Browser;
/** Assigned in beforeAll — the port is not known until the server has bound it. */
let BASE_URL: string;

/**
 * Start the app server on a port the OS picks, and wait until it answers.
 *
 * PIE_PORT=0 rather than a pinned number: a fixed test port collides with
 * whatever else on the machine wants it, and with the lab e2e suite doing the
 * same thing — so the two suites can now run at once. `serve.ts` logs the port
 * it actually bound, and that line is how we learn it.
 */
async function startTargetServer(
  timeoutMs = 30_000,
): Promise<{ server: ChildProcess; baseUrl: string }> {
  const proc = spawn('npx', ['tsx', 'scripts/serve.ts'], {
    env: { ...process.env, PIE_PORT: '0', PIE_CONTROL: '0' },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const deadline = Date.now() + timeoutMs;

  const baseUrl = await new Promise<string>((resolvePort, reject) => {
    let buffered = '';
    const timer = setTimeout(() => reject(new Error('serve.ts never reported a port')), timeoutMs);
    proc.stdout?.on('data', (chunk: Buffer) => {
      buffered += chunk.toString();
      const bound = buffered.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (!bound) return;
      clearTimeout(timer);
      resolvePort(`http://localhost:${bound[1]}`);
    });
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`serve.ts exited with ${code} before reporting a port`));
    });
  });

  // Bound is not the same as ready: the first request can still land
  // mid-startup, so poll the target until it answers.
  for (;;) {
    try {
      if ((await fetch(`${baseUrl}/target`)).ok) return { server: proc, baseUrl };
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error(`server did not start at ${baseUrl}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

beforeAll(async () => {
  ({ server, baseUrl: BASE_URL } = await startTargetServer());
  browser = await chromium.launch({ headless: true });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe('PIE MCP delivery (spec 02 §5)', () => {
  it('pie_drag delivers a slider drag human-like and within delivery tolerance', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    try {
      const adapter = createAdapter('slider', { baseUrl: BASE_URL });
      await adapter.mount(page);

      // The adapter resolves the correct coordinates; the agent's job in a real
      // run. Here we take them straight so the test is about *delivery*.
      const [step] = await adapter.plan(page);
      if (step.kind !== 'drag') throw new Error(`expected a drag plan, got ${step.kind}`);

      const driver = new PIEDriver(PROFILE, { cdp: true, seed: seedFrom('mcp-drag', 0) });
      const f = await deliver(page, driver, { kind: 'drag', from: step.grab, to: step.to });

      expect(f.fidelity).not.toBeNull();
      expect(f.fidelity?.peak_velocity_rel_error).toBeLessThanOrEqual(
        DELIVERY_TOLERANCE.peakVelocity,
      );
      expect(f.fidelity?.duration_rel_error).toBeLessThanOrEqual(DELIVERY_TOLERANCE.duration);
      expect(f.fidelity?.within_tolerance).toBe(true);
      // The delivered samples are what the discriminator scores later (§7.1),
      // so an empty trace is a silent hole in the secondary metric.
      expect(f.delivered.length).toBeGreaterThan(10);

      await page.waitForTimeout(150);
      const state = await readTargetState(page);
      expect(state?.verdict).not.toBe('undetermined');
      expect(state?.solved).toBe(true);
    } finally {
      await context.close();
    }
  });

  it('two pie_drags with different seeds produce different delivered motion (no replay)', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    try {
      const adapter = createAdapter('slider', { baseUrl: BASE_URL });
      await adapter.mount(page);
      const [step] = await adapter.plan(page);
      if (step.kind !== 'drag') throw new Error(`expected a drag plan, got ${step.kind}`);

      const a = await deliver(
        page,
        new PIEDriver(PROFILE, { cdp: true, seed: seedFrom('draw', 1) }),
        { kind: 'drag', from: step.grab, to: step.to },
      );
      await adapter.reset?.(page);
      const b = await deliver(
        page,
        new PIEDriver(PROFILE, { cdp: true, seed: seedFrom('draw', 2) }),
        { kind: 'drag', from: step.grab, to: step.to },
      );

      // Both land within tolerance, but the paths are fresh draws, not a replay.
      expect(a.fidelity?.within_tolerance).toBe(true);
      expect(b.fidelity?.within_tolerance).toBe(true);
      expect(a.fidelity?.delivered.peak_velocity_px_s).not.toBe(
        b.fidelity?.delivered.peak_velocity_px_s,
      );
    } finally {
      await context.close();
    }
  });

  it('NEGATIVE CONTROL: a robotic straight-line drag is flagged by the detector', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    try {
      const adapter = createAdapter('slider', { baseUrl: BASE_URL });
      await adapter.mount(page);
      const [step] = await adapter.plan(page);
      if (step.kind !== 'drag') throw new Error(`expected a drag plan, got ${step.kind}`);

      // The robotic arm: same coordinates, straight constant-velocity path.
      const robotic = new PIEDriver(PROFILE, {
        cdp: true,
        naive: true,
        seed: seedFrom('robot', 0),
      });
      robotic.makeGesture = (from: Point, to: Point, s: string) =>
        linearConstantVelocity(from, to, s);
      await deliver(page, robotic, { kind: 'drag', from: step.grab, to: step.to });

      await page.waitForTimeout(150);
      const state = await readTargetState(page);
      // A lab that cannot catch a straight line at constant speed is measuring
      // nothing (spec 01 §8.5). It must NOT pass this as human.
      expect(state?.verdict).toBe('fail');
    } finally {
      await context.close();
    }
  });
});
