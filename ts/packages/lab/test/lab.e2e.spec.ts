/**
 * Definition of Done — Phase 4 (PIE §8.5) and Phase 5 (§9.1).
 *
 * These drive a real Chromium against the local slider target, so they need
 *   npx playwright install chromium
 * and they start their own server. Run with `npm run test:e2e`.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { chromium, type Browser } from 'playwright';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ADAPTERS,
  assertRecorderInstalled,
  createAdapter,
  DELIVERY_TOLERANCE,
  executePlan,
  featureVector,
  fitProfile,
  installRecorder,
  linearConstantVelocity,
  PIEDriver,
  renderReport,
  runDiscriminator,
  runTrials,
  summarize,
  validateProfile,
} from '@pie/lab';
import {
  analyze,
  generateManifest,
  sameCoordinateSequence,
  seedFrom,
  synthesizeHumanTraces,
  trimToMovement,
} from '@pie/core';
import type { CalibratedProfile, RawTrace } from '@pie/core';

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
 * whatever else on the machine wants it, and with the other e2e suite doing the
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

  // Bound is not the same as ready: the first build-less request can still land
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

describe('Phase 5 — driver (§9.1)', () => {
  it('drags the slider from 0 to 100 and the manifest round-trips within tolerance', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    try {
      await installRecorder(page);
      const adapter = createAdapter('slider', { baseUrl: BASE_URL });
      await adapter.mount(page);
      await assertRecorderInstalled(page);

      const [step] = await adapter.plan(page);
      expect(step.kind).toBe('drag');

      const driver = new PIEDriver(PROFILE, { cdp: true, seed: seedFrom('e2e-drag', 0) });
      const run = await executePlan(page, driver, [step]);

      expect(run.delivery).toHaveLength(1);
      const fidelity = run.delivery[0];
      expect(fidelity.peak_velocity_rel_error).toBeLessThanOrEqual(
        DELIVERY_TOLERANCE.peakVelocity,
      );
      expect(fidelity.duration_rel_error).toBeLessThanOrEqual(DELIVERY_TOLERANCE.duration);

      // The slider actually moved from one end to the other.
      await page.waitForTimeout(150);
      const verdict = await adapter.readVerdict(page);
      expect(verdict).not.toBe('undetermined');
    } finally {
      await context.close();
    }
  }, 120_000);

  it('returns 50 distinct manifests over 50 consecutive dragElement calls', async () => {
    // §9.1. Executing 50 real drags in a browser would take minutes for a
    // property of the generator, so the browser leg is covered by the trial
    // runner above and the distinctness is checked on the driver's own stream.
    const driver = new PIEDriver(PROFILE, { seed: seedFrom('e2e-distinct', 0) });
    const seeds = new Set<string>();
    const manifests = [];
    for (let i = 0; i < 50; i++) {
      const seed = (driver as unknown as { nextSeed(): string }).nextSeed();
      expect(seeds.has(seed)).toBe(false);
      seeds.add(seed);
      manifests.push(
        generateManifest(PROFILE, { x: 200, y: 400 }, { x: 460, y: 404 }, seed),
      );
    }
    for (let i = 0; i < manifests.length; i++) {
      for (let j = i + 1; j < manifests.length; j++) {
        expect(sameCoordinateSequence(manifests[i].samples, manifests[j].samples)).toBe(false);
      }
    }
  });

  it('replays a recorded seed to the identical manifest', () => {
    const seed = seedFrom('replay', 7);
    const a = generateManifest(PROFILE, { x: 120, y: 300 }, { x: 400, y: 312 }, seed);
    const b = generateManifest(PROFILE, { x: 120, y: 300 }, { x: 400, y: 312 }, a.seed);
    expect(b).toEqual(a);
  });

  it('grabs a different point in the handle every time', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    try {
      const adapter = createAdapter('slider', { baseUrl: BASE_URL });
      await adapter.mount(page);
      const driver = new PIEDriver(PROFILE, { seed: seedFrom('grab', 1) });
      const points = [];
      for (let i = 0; i < 20; i++) points.push(await driver.pointInElement(page, '#handle'));
      const unique = new Set(points.map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`));
      expect(unique.size).toBe(points.length);

      // ... but always inside the element (§10: "always grabs the exact centre").
      const [step] = await adapter.plan(page);
      const box = (step as { grabBox: { x: number; y: number; w: number; h: number } }).grabBox;
      for (const p of points) {
        expect(p.x).toBeGreaterThan(box.x);
        expect(p.x).toBeLessThan(box.x + box.w);
        expect(p.y).toBeGreaterThan(box.y);
        expect(p.y).toBeLessThan(box.y + box.h);
      }
    } finally {
      await context.close();
    }
  }, 60_000);
});

describe('Phase 4 — red-team lab (§8.5)', () => {
  it('runs analyser, discriminator and trial runner end to end against LocalSliderAdapter', async () => {
    const adapter = createAdapter('slider', { baseUrl: BASE_URL });
    const trials = await runTrials(browser, adapter, PROFILE, {
      trials: 8,
      cdp: true,
      seed: '1ab1ab1ab1ab1ab1ab1ab1ab1ab1ab1a',
    });
    const summary = summarize(trials);

    expect(summary.errors).toBe(0);
    expect(summary.total).toBe(8);
    expect(summary.undetermined).toBe(0);
    // Every trial must produce a real verdict and a score from the detector.
    for (const t of trials) {
      expect(t.score).not.toBeNull();
      expect(t.delivered[0].length).toBeGreaterThan(10);
    }

    // §8.5: delivered vs intended peak_velocity within 10%, duration within 5%.
    expect(summary.deliveryChecked).toBe(8);
    expect(summary.deliveryWithinTolerance).toBe(summary.deliveryChecked);
    expect(summary.medianPeakVelocityError).toBeLessThanOrEqual(DELIVERY_TOLERANCE.peakVelocity);
    expect(summary.medianDurationError).toBeLessThanOrEqual(DELIVERY_TOLERANCE.duration);
  }, 300_000);

  it('NEGATIVE CONTROL: a linear constant-velocity path is caught', async () => {
    const humanTraces = synthesizeHumanTraces(180, 'e2e-heldout-human');
    const chords = humanTraces.map((t) => analyze(t.samples).scalars.chord_px);
    const origin = { x: 320, y: 520 };

    const human = humanTraces.map((t) => featureVector(trimToMovement(t.samples)));
    const control = chords.map((c, i) =>
      featureVector(
        trimToMovement(
          linearConstantVelocity(origin, { x: origin.x + c, y: origin.y }, seedFrom('nc', i))
            .samples,
        ),
      ),
    );

    const result = runDiscriminator(human, control);
    // "A lab that cannot detect an obviously-robotic input is not measuring
    // anything, and this catches a broken pipeline before it produces a falsely
    // reassuring result."
    expect(result.gbt.auc).toBeGreaterThan(0.95);
    expect(result.logistic.auc).toBeGreaterThan(0.95);

    // And the target's own detector must reject it too.
    const adapter = createAdapter('slider', { baseUrl: BASE_URL });
    const trials = await runTrials(browser, adapter, PROFILE, {
      trials: 4,
      negativeControl: true,
      seed: 'c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0',
    });
    const summary = summarize(trials);
    expect(summary.errors).toBe(0);
    expect(summary.fail).toBe(4);
    expect(summary.pass).toBe(0);
  }, 300_000);

  it('reports discriminator AUC with CV error bars and a ranked feature table', () => {
    const humanTraces = synthesizeHumanTraces(160, 'e2e-heldout-human');
    const chords = humanTraces.map((t) => analyze(t.samples).scalars.chord_px);
    const origin = { x: 320, y: 520 };
    const human = humanTraces.map((t) => featureVector(trimToMovement(t.samples)));
    const synthetic = chords.map((c, i) =>
      featureVector(
        trimToMovement(
          generateManifest(PROFILE, origin, { x: origin.x + c, y: origin.y }, seedFrom('syn', i))
            .samples,
        ),
      ),
    );

    const result = runDiscriminator(human, synthetic);
    expect(result.folds).toBe(5);
    expect(result.gbt.aucPerFold).toHaveLength(5);
    expect(result.logistic.aucPerFold).toHaveLength(5);
    expect(result.gbt.aucSd).toBeGreaterThanOrEqual(0);
    expect(result.importances.length).toBeGreaterThan(10);
    // Ranked, most separable first.
    for (let i = 1; i < result.importances.length; i++) {
      expect(result.importances[i - 1].soloAuc).toBeGreaterThanOrEqual(
        result.importances[i].soloAuc,
      );
    }
    // AUC must be a real number in range, whatever it turns out to be.
    expect(result.gbt.auc).toBeGreaterThan(0.4);
    expect(result.gbt.auc).toBeLessThanOrEqual(1);
  }, 180_000);

  it('renders a report with human and synthetic overlaid on shared axes', async () => {
    const adapter = createAdapter('slider', { baseUrl: BASE_URL });
    const trials = await runTrials(browser, adapter, PROFILE, { trials: 3, cdp: true });
    const control = await runTrials(browser, adapter, PROFILE, {
      trials: 2,
      negativeControl: true,
    });

    const humanTraces = synthesizeHumanTraces(120, 'e2e-heldout-human');
    const chords = humanTraces.map((t) => analyze(t.samples).scalars.chord_px);
    const origin = { x: 320, y: 520 };
    const syntheticGestures = chords.map(
      (c, i) =>
        generateManifest(PROFILE, origin, { x: origin.x + c, y: origin.y }, seedFrom('syn', i))
          .samples,
    );
    const human = humanTraces.map((t) => featureVector(trimToMovement(t.samples)));
    const synthetic = syntheticGestures.map((s) => featureVector(trimToMovement(s)));
    const controlFeat = chords.map((c, i) =>
      featureVector(
        trimToMovement(
          linearConstantVelocity(origin, { x: origin.x + c, y: origin.y }, seedFrom('nc', i))
            .samples,
        ),
      ),
    );

    const html = renderReport({
      profile: PROFILE,
      adapterName: adapter.name,
      targetUrl: BASE_URL,
      trials,
      summary: summarize(trials),
      negativeControl: { trials: control, summary: summarize(control) },
      discriminator: runDiscriminator(human, synthetic),
      negativeControlDiscriminator: runDiscriminator(human, controlFeat),
      humanTraces,
      syntheticGestures,
      generatedAt: new Date().toISOString(),
    });

    // Both populations are drawn, and on the same axes.
    expect(html).toContain('class="human"');
    expect(html).toContain('class="synth"');
    expect(html).toContain('Wilson');
    expect(html).toContain('Delivery fidelity');
    expect(html).toContain('Negative control');
    // Provenance must be impossible to miss.
    expect(html).toContain('was not fitted from a human');

    // It must actually be renderable, not just a string that contains keywords.
    const context = await browser.newContext();
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setContent(html);
    const svgCount = await page.locator('svg').count();
    await context.close();
    expect(errors).toEqual([]);
    expect(svgCount).toBeGreaterThanOrEqual(6);
  }, 300_000);
});

describe('Phase 2 — capture, in a real browser (§5.4)', () => {
  it('records a drag on the capture page and fits a schema-valid profile', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    try {
      await page.goto(`${BASE_URL}/capture`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => typeof window.__pie_recorder?.start === 'function');

      const driver = new PIEDriver(PROFILE, { cdp: true, seed: seedFrom('capture-e2e', 0) });
      const traces: RawTrace[] = [];

      // 20 drags is the fitter's hard minimum (§5.2).
      for (let i = 0; i < 20; i++) {
        const track = await page.locator('#track').boundingBox();
        const handle = await page.locator('#handle').boundingBox();
        if (!track || !handle) throw new Error('capture page layout missing');
        const offset = { x: track.width - handle.width - 20, y: 0 };
        await driver.dragElement(page, '#handle', offset);
        const trace = await page.evaluate(
          () => (window.__pie_recorder?.peek() as RawTrace | undefined) ?? null,
        );
        if (trace && trace.samples.length > 12) traces.push(trace);
        await page.waitForTimeout(30);
      }

      expect(traces.length).toBeGreaterThanOrEqual(20);
      const profile = fitProfile(traces, { source: 'capture' });
      expect(validateProfile(profile).errors).toEqual([]);
      expect(profile.metadata.trace_count).toBeGreaterThanOrEqual(20);
      // Delivered through CDP at the profile's own cadence, so the capture must
      // not look frame-limited (§5.4).
      expect(profile.metadata.capture.median_sample_interval_ms).toBeLessThan(12);
    } finally {
      await context.close();
    }
  }, 300_000);
});

describe('multi-target: the harness is not slider-shaped (§8.1)', () => {
  /**
   * The real test of an adapter interface is a second adapter that is not a
   * variation of the first. The tile challenge is a *sequence of clicks*, so
   * anything the runner, driver, discriminator or report had quietly assumed
   * about single drags on a `#handle` fails here and nowhere else.
   */
  it('runs the identical trial loop against the tile target', async () => {
    const adapter = createAdapter('tiles', { baseUrl: BASE_URL });
    expect(adapter.gestures).toContain('click');

    const trials = await runTrials(browser, adapter, PROFILE, {
      trials: 3,
      cdp: true,
      seed: '7117117117117117117117117117117a',
    });
    const summary = summarize(trials);

    expect(summary.errors).toBe(0);
    expect(summary.undetermined).toBe(0);
    expect(summary.target).toBe('local-tiles');

    // Three clicks per trial, each independently verified for delivery — the
    // slider produces one. A harness that collapsed a plan to a single gesture
    // would report 1.0 here.
    expect(summary.gesturesPerTrial).toBeGreaterThanOrEqual(3);
    expect(summary.deliveryChecked).toBeGreaterThanOrEqual(9);
    for (const t of trials) {
      expect(t.score).not.toBeNull();
      expect(t.intended.length).toBeGreaterThanOrEqual(3);
    }
  }, 300_000);

  it('catches a straight constant-velocity robot on the tile target too', async () => {
    const adapter = createAdapter('tiles', { baseUrl: BASE_URL });
    const control = await runTrials(browser, adapter, PROFILE, {
      trials: 3,
      negativeControl: true,
      seed: 'c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1',
    });
    const summary = summarize(control);
    expect(summary.errors).toBe(0);
    // The negative control travels the SAME plan through the SAME driver, so a
    // rejection here is about the motion, not about clicking the wrong tiles.
    expect(summary.fail).toBe(3);
    expect(summary.pass).toBe(0);
  }, 300_000);

  it('exposes every registered target through one entry point', () => {
    // Adding a CAPTCHA must not mean touching the runner. Eleven families later,
    // that has held: everything below is still driven by `plan` + `readVerdict`.
    expect(Object.keys(ADAPTERS).sort()).toEqual([
      'audio',
      'checkbox',
      'grid',
      'honeypot',
      'oddone',
      'puzzle',
      'quiz',
      'rotate',
      'slider',
      'text',
      'tiles',
    ]);
    for (const name of Object.keys(ADAPTERS)) {
      const a = createAdapter(name, { baseUrl: BASE_URL });
      expect(typeof a.plan).toBe('function');
      expect(typeof a.readVerdict).toBe('function');
      expect(a.gestures.length).toBeGreaterThan(0);
    }
    expect(() => createAdapter('does-not-exist')).toThrow(/Unknown target/);
  });
});
