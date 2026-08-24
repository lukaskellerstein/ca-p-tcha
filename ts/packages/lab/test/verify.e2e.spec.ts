/**
 * The server-side verdict (spec 04 §4).
 *
 * A real CAPTCHA is two-sided: the widget collects, a server decides, and the
 * relying party verifies a token out of band. Ours decided in the page and
 * published its own feature vector on `window` — so the verdict was forgeable,
 * the target handed the agent its own features, and there was nowhere shared to
 * put the calibrated cut of §3.4.
 *
 * What is asserted here is the *contract*, not the arithmetic: the scoring
 * itself is the family's own `score()`, shared with the page, so parity is
 * structural. (The empirical check — every recorded trial replayed through
 * `score()` reproducing the flag the live page published — ran at 220/220 over
 * the coverage corpus, which is gitignored and so cannot be a CI fixture.)
 */

import { type ChildProcess, spawn } from 'node:child_process';
import type { Telemetry } from '@pie/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let proc: ChildProcess;
let BASE_URL = '';

async function startServer(env: Record<string, string>): Promise<ChildProcess> {
  const p = spawn('npx', ['tsx', 'scripts/serve.ts'], {
    env: { ...process.env, PIE_PORT: '0', PIE_CONTROL: '0', ...env },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  BASE_URL = await new Promise<string>((res, rej) => {
    let buf = '';
    const timer = setTimeout(() => rej(new Error('serve.ts never reported a port')), 60_000);
    p.stdout?.on('data', (c: Buffer) => {
      buf += c.toString();
      const m = buf.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (!m) return;
      clearTimeout(timer);
      res(m[0]);
    });
  });
  return p;
}

// biome-ignore lint/suspicious/noExplicitAny: a JSON response body is genuinely any
async function post(path: string, body: unknown): Promise<{ status: number; json: any }> {
  const r = await fetch(`${BASE_URL}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: await r.json() };
}

/**
 * A minimal slider attempt: a straight constant-velocity drag.
 *
 * Chosen because it is the negative control's own signature, so the detector
 * must have a strong opinion about it — a fixture the detector shrugs at would
 * assert nothing.
 */
function roboticSliderTelemetry(): Telemetry {
  const samples = Array.from({ length: 40 }, (_, i) => ({
    x: 100 + i * 10,
    y: 300,
    t: i * 16,
  }));
  return {
    family: 'slider',
    instance: { family: 'slider', seed: 'fixed', difficulty: 'standard' },
    challengeVersion: 'slider-1',
    payload: { samples, reached: true },
  };
}

describe('the server-side verdict (spec 04 §4)', () => {
  beforeAll(async () => {
    proc = await startServer({});
  }, 90_000);
  afterAll(() => {
    proc?.kill();
  });

  it('scores an attempt server-side and says so', async () => {
    const { status, json } = await post('/api/challenge/verify', roboticSliderTelemetry());
    expect(status).toBe(200);
    expect(json.verdictSource).toBe('server');
    expect(json.detectorVersion).toBe('slider-1');
    // The straight constant-velocity line is what every detector must catch.
    expect(json.flagged).toBe(true);
    expect(json.answered).toBe(true);
  });

  it('applies the calibrated operating point, not a hard-coded 0.5', async () => {
    const { json } = await post('/api/challenge/verify', roboticSliderTelemetry());
    // Null would mean the family has no calibrated cut and the row would be
    // rendered uncalibrated — never silently scored at another family's
    // threshold (spec 04 §3.4).
    expect(json.operatingPoint).not.toBeNull();
    expect(json.operatingPoint.fpr).toBe(0.05);
    expect(json.operatingPoint.difficulty).toBe('standard');
    expect(typeof json.operatingPoint.cut).toBe('number');
    // The whole point: the measured cut is nowhere near the old constant.
    expect(json.operatingPoint.cut).not.toBe(0.5);
  });

  it('mints a single-use token, as siteverify does', async () => {
    const { json } = await post('/api/challenge/verify', roboticSliderTelemetry());
    expect(typeof json.token).toBe('string');
    const first = await post('/api/challenge/redeem', { token: json.token });
    expect(first.status).toBe(200);
    expect(first.json.flagged).toBe(true);
    // Without this the endpoint is a verdict oracle a solver could poll until
    // it liked the answer.
    const second = await post('/api/challenge/redeem', { token: json.token });
    expect(second.status).toBe(400);
    expect(second.json.error).toMatch(/spent/);
  });

  it('refuses an unknown family rather than guessing', async () => {
    const t = { ...roboticSliderTelemetry(), family: 'nosuchfamily' };
    const { status } = await post('/api/challenge/verify', t);
    expect(status).toBe(404);
  });

  it('publishes features by default, for the explorer and the report', async () => {
    const { json } = await post('/api/challenge/verify', roboticSliderTelemetry());
    expect(json.features).not.toBeNull();
    expect(typeof json.score).toBe('number');
  });
});

describe('PIE_EXPOSE_FEATURES=0 — what a measured run sees (spec 04 §4.2)', () => {
  let quiet: ChildProcess;
  beforeAll(async () => {
    quiet = await startServer({ PIE_EXPOSE_FEATURES: '0' });
  }, 90_000);
  afterAll(() => {
    quiet?.kill();
  });

  it('withholds the feature vector while still returning the verdict', async () => {
    const { json } = await post('/api/challenge/verify', roboticSliderTelemetry());
    // A challenge that hands back `{ order_disorder: 0.0, … }` is not the
    // artefact that gets deployed, and any claim about what an agent could do
    // against these families is bounded by that difference.
    expect(json.features).toBeNull();
    expect(json.score).toBeNull();
    // The verdict itself is unaffected — this gates disclosure, not scoring.
    expect(json.flagged).toBe(true);
  });
});
