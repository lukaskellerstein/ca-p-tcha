/**
 * Definition of Done for spec 03 — every family, through the unchanged harness.
 *
 * The acceptance criterion for the whole spec is the negative control (§8):
 * "if a family's detector does not flag the robotic arm, that family's row is
 * decoration". So this suite drives each of the eleven challenges twice, with
 * the same plan through the same driver, and asserts:
 *
 *   PIE arm      answers correctly, and delivery is within tolerance
 *   robotic arm  is FLAGGED
 *
 * It runs at a small N on purpose. This is a *wiring* check — the measurement is
 * `npm run coverage`, which runs the same two arms at N=30 and writes the rates
 * with their intervals. A rate from three trials is not a rate.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAdapter, runTrials, summarize } from '@pie/lab';
import { seedFrom } from '@pie/core';
import type { CalibratedProfile, TypingProfile } from '@pie/core';

const PROFILE: CalibratedProfile = JSON.parse(
  readFileSync('../data/profiles/ref-synthetic-0001.calibrated.json', 'utf8'),
);
const TYPING_PATH = '../data/profiles/ref-synthetic-typing-0001.json';
const TYPING: TypingProfile | undefined = existsSync(TYPING_PATH)
  ? JSON.parse(readFileSync(TYPING_PATH, 'utf8'))
  : undefined;

/** Big enough for every challenge; the adapter refuses to aim below the fold. */
const VIEWPORT = { width: 1280, height: 1000 };

let server: ChildProcess;
let browser: Browser;
let BASE_URL: string;

async function startTargetServer(timeoutMs = 60_000): Promise<{ proc: ChildProcess; baseUrl: string }> {
  const proc = spawn('npx', ['tsx', 'scripts/serve.ts'], {
    env: { ...process.env, PIE_PORT: '0', PIE_CONTROL: '0' },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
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
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if ((await fetch(`${baseUrl}/target`)).ok) return { proc, baseUrl };
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error(`server did not start at ${baseUrl}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

beforeAll(async () => {
  ({ proc: server, baseUrl: BASE_URL } = await startTargetServer());
  browser = await chromium.launch({ headless: true });
}, 180_000);

afterAll(async () => {
  await browser?.close();
  server?.kill();
});

/** Every registered family, and what the oracle arm should achieve on it. */
const FAMILIES = [
  'slider',
  'tiles',
  'text',
  'grid',
  'oddone',
  'puzzle',
  'rotate',
  'checkbox',
  'audio',
  'honeypot',
  'quiz',
] as const;

describe('spec 03 — every family, both arms', () => {
  for (const family of FAMILIES) {
    it(
      `${family}: PIE answers it, and the negative control is flagged`,
      async () => {
        // A pinned instance, because a test that draws a fresh challenge every
        // run cannot reproduce its own failure — which is the whole argument
        // for §3.3. `npm run coverage` is where instances vary, and where
        // instance-to-instance spread belongs.
        const adapter = createAdapter(family, {
          baseUrl: BASE_URL,
          difficulty: 'standard',
          seed: 'a17c3f92b4e0',
        });

        const pie = await runTrials(browser, adapter, PROFILE, {
          trials: 3,
          seed: seedFrom(`family-${family}`, 1),
          cdp: true,
          typing: TYPING,
          viewport: VIEWPORT,
        });
        const control = await runTrials(browser, adapter, PROFILE, {
          trials: 2,
          seed: seedFrom(`control-${family}`, 1),
          cdp: true,
          negativeControl: true,
          typing: TYPING,
          viewport: VIEWPORT,
        });

        // No trial may have crashed: an error here is the harness failing, and
        // it would otherwise disappear into a rate.
        for (const t of [...pie, ...control]) expect(t.error).toBeUndefined();

        // The oracle plan is the correct answer, so it must be able to answer —
        // whether it is flagged is the measurement, not a requirement.
        //
        // At least once, not every time, and that is not a softened bound: on
        // the precision families the *answer* rate is itself a measurement.
        // Measured, PIE lands 11-16 px from the notch and misses the standard
        // ±5 px rung about two times in three, which is a finding about the
        // motor model rather than a broken plan. `npm run coverage` reports that
        // rate with its interval; this test only proves the plan is deliverable.
        const answered = pie.filter((t) => t.answered === true).length;
        expect(answered, `${family}: the oracle plan never answered it`).toBeGreaterThan(0);

        // THE acceptance criterion (§8). A detector that lets a straight
        // constant-velocity line through has not earned any other verdict.
        //
        // Read from `flagged`, not from the score: a detector may flag on a
        // decisive fact (a pasted value, an answer that predates the audio)
        // without the weighted score moving at all.
        const controlFlagged = control.filter((t) => t.flagged === true).length;
        expect(
          controlFlagged,
          `${family}: the negative control was NOT flagged — this family's row is decoration`,
        ).toBe(control.length);

        // Delivery fidelity, where there was a pointer gesture to check.
        const s = summarize(pie);
        if (s.deliveryChecked > 0) {
          expect(s.deliveryWithinTolerance / s.deliveryChecked).toBeGreaterThanOrEqual(0.8);
        }

        // Every family publishes its instance, or a run record cannot say what
        // was on screen (§3.3).
        expect(pie[0].instance?.family).toBe(family === 'slider' ? 'slider' : family);
        expect(pie[0].instance?.difficulty).toBeTruthy();
      },
      240_000,
    );
  }

  it(
    'delivers typed answers with human keystroke timing, not a fill()',
    async () => {
      // The §4.1 closed loop: what the page received has to match what the
      // engine asked for, or the text families are measuring the transport.
      const adapter = createAdapter('text', { baseUrl: BASE_URL, difficulty: 'easy' });
      const trials = await runTrials(browser, adapter, PROFILE, {
        trials: 3,
        seed: seedFrom('typing-fidelity', 1),
        cdp: true,
        typing: TYPING,
        viewport: VIEWPORT,
      });

      const typing = trials.flatMap((t) => t.typing);
      expect(typing.length, 'no typed field was checked').toBeGreaterThan(0);
      for (const t of typing) {
        // The page must have seen roughly the keystrokes that were sent.
        expect(t.keystroke_retention).toBeGreaterThan(0.9);
        expect(t.delivered.dwell_sd_ms).toBeGreaterThan(1);
      }
      const within = typing.filter((t) => t.within_tolerance).length;
      expect(within / typing.length).toBeGreaterThanOrEqual(0.6);
    },
    240_000,
  );
});
