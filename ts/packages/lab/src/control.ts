/**
 * One on-demand delivery run, triggered from a challenge page.
 *
 * This is the *motor* half of Experiment 02 with the model taken out: the plan
 * comes from the adapter's own `plan()` — the oracle, the known-correct answer —
 * and only the delivery arm varies. So what it measures is how the pointer
 * moved, never whether something could work out which tile to click.
 *
 * That distinction is the whole reason this is not a measurement. A solve rate
 * needs perception in the loop (`py/run_experiment.py`); a run from here is
 * exploratory, and `notMeasurement` travels with every result so a number
 * lifted off this screen cannot quietly become a citation.
 *
 * It lives in @pie/lab rather than in `scripts/serve.ts` because it is real
 * logic with real failure modes, and it should be testable without an HTTP
 * server in front of it.
 */

import { chromium, type Browser, type Page } from 'playwright';
import { keyRecorderSource, recorderSource } from '@pie/core';
import type { CalibratedProfile, Point, Sample, TypingProfile } from '@pie/core';
import { linearConstantVelocity } from './baselines.js';
import { createAdapter, type Verdict } from './adapter.js';
import { executePlan, type DeliveryFidelity } from './runner.js';
import { PIEDriver } from './driver.js';
import { DEFAULT_CDP_ENDPOINT, DEFAULT_TARGET_URL } from './ports.js';

/**
 * The three delivery arms, matching `py/tools.py` exactly.
 *
 * `pie` is the measurement; the other two are controls, and `robotic-line` is
 * the one that must be flagged — a pipeline that cannot catch a straight line at
 * constant velocity says nothing reassuring when it fails to flag anything else.
 */
export const ARMS = ['pie', 'robotic-line', 'robotic-pw'] as const;
export type Arm = (typeof ARMS)[number];

export function isArm(value: unknown): value is Arm {
  return typeof value === 'string' && (ARMS as readonly string[]).includes(value);
}

declare global {
  interface Window {
    /** Published by @pie/ui's AgentPanel. The handle on "the tab that asked". */
    __pie_client_id?: string;
  }
}

/** Big enough for the tiles grid, which is the widest challenge in the repo. */
const DEFAULT_VIEWPORT = { width: 1280, height: 900 };

/**
 * Find the open tab that published `clientId`.
 *
 * Every page in the browser is asked, because the one we want is not
 * necessarily the frontmost and may not be the only tab on that URL. A page
 * that is mid-navigation or cross-origin throws on evaluate, so each is tried
 * independently rather than letting one bad tab abort the search.
 */
async function findPageByClientId(browser: Browser, clientId: string): Promise<Page | null> {
  for (const context of browser.contexts()) {
    for (const page of context.pages()) {
      if (page.isClosed()) continue;
      try {
        const found = await page.evaluate(() => window.__pie_client_id ?? null);
        if (found === clientId) return page;
      } catch {
        // Not a page we can talk to. Keep looking.
      }
    }
  }
  return null;
}

export type ControlRunOptions = {
  arm: Arm;
  /** Adapter name — any key of `ADAPTERS`. */
  target: string;
  profile: CalibratedProfile;
  /** Required only by the families that type (spec 03 §4.1). */
  typing?: TypingProfile;
  baseUrl?: string;
  cdpEndpoint?: string;
  seed: string;
  /**
   * Viewport for the run. Defaults to something the widest challenge fits in.
   *
   * Not optional in practice: the shared CDP browser is whatever size it was
   * launched at, and the tiles grid does not fit a small window. The adapter
   * refuses to aim at an element outside the viewport — correctly, since such a
   * gesture is never delivered — so a run inherits a silent dependency on how
   * someone happened to size a window unless this is pinned.
   */
  viewport?: { width: number; height: number };
  /**
   * Attach to the shared CDP browser when one is up. Default true.
   *
   * A test sets this false: attaching means the run inherits whatever state and
   * window size someone else's session left behind, which is fine for a button
   * press you are watching and fatal for an assertion.
   */
  attachToShared?: boolean;
  /** Only consulted when a browser is launched. Default false — you want to watch it. */
  headless?: boolean;
  /**
   * Drive the already-open tab whose `window.__pie_client_id` matches, instead
   * of opening a new one.
   *
   * This is the difference between watching the agent work on the page in front
   * of you and having a second window appear beside it. It only resolves when
   * the page is in a browser we can reach over CDP — i.e. one started with a
   * debugging port (`npm run serve -- --with-cdp`, or `npm run browser`). An
   * ordinary Chrome has no CDP endpoint and cannot be attached to, so a run from
   * there still falls back to opening a page of its own.
   */
  attachToPageId?: string;
};

export type ControlRunResult = {
  arm: Arm;
  target: string;
  seed: string;
  /**
   * The challenge's own bottom line. Note that a target is entitled to fold the
   * flag into this — the slider computes `solved = reached && !flagged` — which
   * is why it is reported alongside the two components rather than instead of
   * them. Reading this field alone turns "answered correctly but detected" into
   * a bare failure, and that distinction is the result.
   */
  solved: boolean;
  /** Was the answer right, independent of how the pointer moved? */
  answered: boolean | null;
  /** Did the target's own detector judge the motion automated? */
  flagged: boolean | null;
  verdict: Verdict;
  score: number | null;
  features: Record<string, number> | null;
  /** Gestures delivered, and how many samples the page actually observed. */
  gestures: { label: string; delivered: number; intended: number }[];
  /**
   * The closed-loop delivery check (§8.2), one row per pointer gesture.
   *
   * `executePlan` has always computed this and this endpoint used to drop it on
   * the floor, which made a gesture mangled in transit indistinguishable from a
   * robotic one: the detector scored whatever arrived and the payload reported
   * the verdict with nothing to say the motion was not the motion sent.
   * Measured on `/puzzle`, a straight-line control that stalled in delivery
   * reached the page with 16 near-stops in it and read as *decelerating into
   * the gap* — silencing the one feature meant to catch it, and escaping.
   */
  delivery: DeliveryFidelity[];
  /**
   * Did every checked gesture land inside §8.5's tolerances?
   *
   * `null` when nothing was checked — the `robotic-pw` arm bypasses the driver,
   * so there is no intended manifest to diff against, and a gesture shorter
   * than eight samples cannot be compared either. Deliberately not `true`:
   * "nothing was measured" must never read as "everything was fine", which is
   * the same failure the `undetermined` verdict carries.
   */
  deliveryOk: boolean | null;
  /** Which browser ran it, so a surprising result can be traced to a surprising setup. */
  browser: 'shared-cdp' | 'launched';
  /**
   * Whether it drove the caller's own tab or opened one.
   *
   * Worth reporting: `new-tab` when you expected `attached` means the page is
   * not in a CDP-reachable browser, which changes what you are looking at.
   */
  page: 'attached' | 'new-tab';
  elapsedMs: number;
  /**
   * Always true. Present in the payload rather than only in the docs because
   * this object is what a caller is tempted to screenshot.
   */
  notMeasurement: true;
};

/**
 * One connection to the shared browser, reused across runs.
 *
 * A connection opened here can never be closed: `browser.close()` on a
 * CDP-attached browser takes the browser down with it, and that browser is the
 * window someone is watching. So connecting per button press accumulated one
 * live Playwright client per press for the life of the server — measured at 25
 * established sockets after 25 presses, each auto-attached to every target in
 * the browser. Caching bounds it at one, and `isConnected()` is what makes the
 * cache honest when the browser goes away underneath it.
 */
let cached: { endpoint: string; browser: Browser } | null = null;

/** Attach to the shared CDP browser if it is up, otherwise launch one. */
async function acquireBrowser(
  endpoint: string,
  attachToShared: boolean,
  headless: boolean,
  /**
   * Did the caller ask for a specific tab?
   *
   * If it did, falling back to a browser of our own is not a degraded success —
   * it is the wrong answer to the question asked. See the throw below.
   */
  wantsOwnTab: boolean,
): Promise<{ browser: Browser; kind: 'shared-cdp' | 'launched'; shared: boolean }> {
  if (attachToShared) {
    if (cached?.endpoint === endpoint && cached.browser.isConnected()) {
      return { browser: cached.browser, kind: 'shared-cdp', shared: true };
    }
    try {
      const browser = await chromium.connectOverCDP(endpoint, { timeout: 1500 });
      cached = { endpoint, browser };
      return { browser, kind: 'shared-cdp', shared: true };
    } catch {
      // No shared browser to attach to.
      cached = null;
      if (wantsOwnTab) {
        // REFUSE, rather than launch a private browser.
        //
        // The old behaviour here was the worst of both worlds: a headed Chromium
        // opened, the gesture ran inside it, and the `finally` closed it again —
        // so from the seat of the person who pressed the button, a window
        // flashed open and vanished and the pointer they wanted to watch never
        // moved in their tab. They asked to drive *this* page; the honest answer
        // when that is impossible is to say so.
        throw new Error(
          `This tab is not in a browser I can reach over CDP (${endpoint}), so I cannot ` +
            'drive it — and running the gesture in a browser of my own would hide the very ' +
            'thing you pressed the button to watch.\n\n' +
            'Start the server with `npm run serve -- --with-cdp` and open this challenge in ' +
            'the Chromium it launches, or press `b` in that terminal to (re)open it. A ' +
            'Chromium whose last tab was closed keeps holding the port without being ' +
            'reachable, and `b` adopts it and gives it a window back.',
        );
      }
    }
  }
  // No specific tab was asked for — a script, a curl, a plain `npm run serve`
  // with no CDP browser at all. Headed by default on purpose: the point of
  // running one of these is usually to watch the pointer move.
  const browser = await chromium.launch({ headless });
  return { browser, kind: 'launched', shared: false };
}

/**
 * Playwright's own input, the `robotic-pw` arm.
 *
 * Deliberately the plain, obvious automation a script would write: jump the
 * mouse to the coordinate and press. No profile is consulted, because the point
 * of this arm is what an off-the-shelf driver looks like.
 */
async function deliverPlaywrightNative(
  page: Page,
  steps: readonly {
    kind: string;
    at?: Point;
    grab?: Point;
    to?: Point;
    into?: Point;
    text?: string;
    ms?: number;
  }[],
): Promise<void> {
  for (const step of steps) {
    if (step.kind === 'click' && step.at) {
      await page.mouse.move(step.at.x, step.at.y);
      await page.mouse.down();
      await page.mouse.up();
    } else if (step.kind === 'drag' && step.grab && step.to) {
      await page.mouse.move(step.grab.x, step.grab.y);
      await page.mouse.down();
      await page.mouse.move(step.to.x, step.to.y);
      await page.mouse.up();
    } else if (step.kind === 'move' && step.to) {
      await page.mouse.move(step.to.x, step.to.y);
    } else if (step.kind === 'wait') {
      await new Promise((r) => setTimeout(r, Math.max(0, step.ms ?? 0)));
    } else if (step.kind === 'type' && step.into && step.text !== undefined) {
      // The off-the-shelf way: click in, then let the driver type as fast as it
      // can. No dwell, no flight structure, no corrections — which is the whole
      // point of this arm.
      await page.mouse.move(step.into.x, step.into.y);
      await page.mouse.down();
      await page.mouse.up();
      await page.keyboard.type(step.text);
    }
  }
}

function driverFor(
  arm: Arm,
  profile: CalibratedProfile,
  seed: string,
  typing?: TypingProfile,
): PIEDriver {
  if (arm === 'pie') return new PIEDriver(profile, { cdp: true, seed, typing });
  // `robotic-line` reuses the driver so the *coordinates* are identical to the
  // pie arm's and only the path between them changes. Anything else would
  // confound the control with a different aim point.
  const driver = new PIEDriver(profile, { cdp: true, naive: true, seed, typing });
  driver.makeGesture = (from: Point, to: Point, s: string) => linearConstantVelocity(from, to, s);
  return driver;
}

export async function runControlTrial(opts: ControlRunOptions): Promise<ControlRunResult> {
  const startedAt = Date.now();
  const adapter = createAdapter(opts.target, {
    baseUrl: opts.baseUrl ?? DEFAULT_TARGET_URL,
  });
  const { browser, kind, shared } = await acquireBrowser(
    opts.cdpEndpoint ?? DEFAULT_CDP_ENDPOINT,
    opts.attachToShared ?? true,
    opts.headless ?? false,
    Boolean(opts.attachToPageId),
  );

  // Prefer the tab the request came from. Only when there isn't one — no CDP,
  // or the page has since gone — do we open our own.
  const attached = opts.attachToPageId
    ? await findPageByClientId(browser, opts.attachToPageId)
    : null;

  // A launched browser owns its context; a shared one must not have its existing
  // contexts closed out from under whatever else is attached to it.
  const context = browser.contexts()[0] ?? (await browser.newContext());
  const page = attached ?? (await context.newPage());

  try {
    if (attached) {
      // Neither navigate nor resize someone's live tab: `mount` would reload the
      // page out from under them, and setViewportSize would resize the window
      // they are watching. Reset the challenge in place instead, which is what
      // the adapter's own between-trials path does.
      await adapter.reset?.(page);
    } else {
      await page.setViewportSize(opts.viewport ?? DEFAULT_VIEWPORT);
      await adapter.mount(page);
      await adapter.reset?.(page);
    }

    // Inject into the live page, not via addInitScript: by now it is loaded.
    // `recorderSource()` is a self-guarding IIFE, so this is a no-op if the page
    // already has one. Without it `executePlan`'s hooks record nothing and every
    // delivered-sample count comes back 0 — which reads as "the page saw
    // nothing" when it actually means "nobody was listening".
    await page.evaluate(recorderSource());
    await page.evaluate(keyRecorderSource());

    const plan = await adapter.plan(page);
    const gestures: ControlRunResult['gestures'] = [];
    let delivery: DeliveryFidelity[] = [];

    if (opts.arm === 'robotic-pw') {
      // Recorded by hand: this arm bypasses the driver, and the sample count is
      // the whole explanation for what its motion does to a detector.
      await page.evaluate(() => window.__pie_recorder?.start({ gesture: 'drag' }));
      await deliverPlaywrightNative(page, plan);
      const seen = await page.evaluate(
        () => (window.__pie_recorder?.stop() as { samples?: unknown[] } | undefined)?.samples ?? [],
      );
      for (const [i, step] of plan.entries()) {
        gestures.push({
          label: step.label ?? `${step.kind} ${i}`,
          // One recording spans the whole plan for this arm, so the count is
          // attributed to the first step rather than split on a guess.
          delivered: i === 0 ? (seen as Sample[]).length : 0,
          intended: 0,
        });
      }
    } else {
      const driver = driverFor(opts.arm, opts.profile, opts.seed, opts.typing);
      const run = await executePlan(page, driver, plan);
      const { intended, delivered } = run;
      delivery = run.delivery;
      for (const [i, step] of plan.entries()) {
        gestures.push({
          label: step.label ?? `${step.kind} ${i}`,
          delivered: delivered[i]?.length ?? 0,
          intended: intended[i]?.length ?? 0,
        });
      }
    }

    const state = await page.evaluate(() => window.__pie_target?.getState() ?? null);
    const verdict = await adapter.readVerdict(page);

    return {
      arm: opts.arm,
      target: opts.target,
      seed: opts.seed,
      solved: state?.solved ?? false,
      // Both of these are null rather than false when the target does not report
      // them: "the detector said nothing" and "the detector cleared it" are
      // different results, and collapsing them invents a pass.
      answered: state?.answered ?? state?.reached ?? null,
      flagged: state?.flagged ?? null,
      verdict,
      score: (await adapter.readScore?.(page)) ?? null,
      features: (await adapter.readFeatures?.(page)) ?? null,
      gestures,
      delivery,
      deliveryOk: delivery.length ? delivery.every((d) => d.within_tolerance) : null,
      browser: kind,
      page: attached ? 'attached' : 'new-tab',
      elapsedMs: Date.now() - startedAt,
      notMeasurement: true,
    };
  } finally {
    // Never close a tab we did not open — that is the user's window — and never
    // close the last one in a shared browser either. Chromium does not exit with
    // its final tab: it goes on running, windowless, still holding the CDP port,
    // and from there nothing on screen can bring it back (`./browser.ts`).
    // Leaving one tab open costs a tab; closing it costs the session.
    const lastWindow = shared && context.pages().filter((p) => !p.isClosed()).length <= 1;
    if (!attached && !lastWindow) await page.close().catch(() => {});
    // Only tear down a browser we started. The shared CDP browser belongs to
    // `npm run browser` and may have an agent run attached to it; closing it
    // here would end that session as a side effect of someone pressing a button.
    if (!shared) await browser.close().catch(() => {});
  }
}
