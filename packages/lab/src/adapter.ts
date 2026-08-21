/**
 * Target adapter (PIE §8.1).
 *
 * The challenge sits behind this interface so the lab has no knowledge of any
 * specific product. The interface is deliberately expressed as a *plan of
 * gestures* rather than "a handle and a target": a slider is one drag, but a
 * tile grid is several clicks, and a rotation is a drag along an arc. An
 * interface that can only say "drag this to there" quietly makes the harness
 * single-purpose.
 *
 * The adapter resolves its own selectors and hands back coordinates. Nothing in
 * the runner or the driver may know what the challenge is made of.
 */

import type { GestureKind, Point } from '@pie/core';
import type { Page } from 'playwright';
import { DEFAULT_TARGET_URL } from './config.js';

export type Box = { x: number; y: number; w: number; h: number };
export type Verdict = 'pass' | 'fail' | 'undetermined';

/**
 * One gesture in a challenge's plan.
 *
 * `grabBox` / `hitBox`, where given, let the driver pick a randomised point
 * inside the element instead of its exact centre — §10 lists "always grabs the
 * exact centre" as a failure mode, and only the adapter knows the geometry.
 */
export type GestureStep =
  | { kind: 'move'; to: Point; toBox?: Box; label?: string }
  | { kind: 'click'; at: Point; hitBox?: Box; label?: string }
  | { kind: 'drag'; grab: Point; grabBox?: Box; to: Point; label?: string };

export interface TargetAdapter {
  readonly name: string;
  /**
   * Gesture kinds this target exercises. The lab uses it to check it has a
   * calibrated profile for each before it starts, rather than discovering the
   * gap on trial 1.
   */
  readonly gestures: readonly GestureKind[];

  /** Navigate and wait for the challenge to be interactive. */
  mount(page: Page): Promise<void>;

  /**
   * The gestures that solve this challenge, in order, with coordinates already
   * resolved against the live page.
   */
  plan(page: Page): Promise<GestureStep[]>;

  /** Resolve the outcome. Must distinguish "failed" from "never resolved". */
  readVerdict(page: Page): Promise<Verdict>;

  /**
   * Optional: if your detector exposes a raw score, surface it — it is far more
   * informative than a binary verdict.
   */
  readScore?(page: Page): Promise<number | null>;

  /**
   * Optional: the detector's own per-feature view, for the report. An optional
   * method rather than something the runner reaches for with `instanceof`,
   * which would tie the harness to one adapter class.
   */
  readFeatures?(page: Page): Promise<Record<string, number> | null>;

  /** Optional: reset between trials within one page, instead of reloading. */
  reset?(page: Page): Promise<void>;
}

/** Shared shape of the page-side contract each local target exposes. */
export type TargetBridge = {
  getState(): {
    verdict: Verdict;
    score: number | null;
    features: Record<string, number> | null;
    solved: boolean;
  };
  reset(): void;
  ready: boolean;
};

declare global {
  interface Window {
    __pie_target?: TargetBridge;
  }
}

async function boxOf(page: Page, selector: string): Promise<Box> {
  const loc = page.locator(selector).first();
  await loc.scrollIntoViewIfNeeded();
  const b = await loc.boundingBox();
  if (!b) throw new Error(`adapter: "${selector}" has no bounding box`);
  return assertOnScreen(page, { x: b.x, y: b.y, w: b.width, h: b.height }, selector);
}

/**
 * Refuse to plan a gesture the browser cannot deliver.
 *
 * An element below the fold takes the click into empty space: the page never
 * sees it, the challenge never resolves, and the trial comes back
 * "undetermined" with no indication of why. That is the quiet-failure mode §8.1
 * warns about — "must distinguish failed from never resolved" — so it is an
 * error at plan time instead.
 */
async function assertOnScreen(page: Page, box: Box, what: string): Promise<Box> {
  const vp = page.viewportSize();
  if (!vp) return box;
  const off =
    box.x < 0 || box.y < 0 || box.x + box.w > vp.width || box.y + box.h > vp.height;
  if (off) {
    throw new Error(
      `adapter: "${what}" is outside the ${vp.width}x${vp.height} viewport ` +
        `(${box.x.toFixed(0)},${box.y.toFixed(0)} ${box.w.toFixed(0)}x${box.h.toFixed(0)}). ` +
        'A gesture aimed there is never delivered and the trial would resolve as ' +
        '"undetermined" for no visible reason.',
    );
  }
  return box;
}

/** Wait for a target page to publish its bridge, then for the challenge to render. */
async function mountLocal(page: Page, url: string, ready: string): Promise<void> {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__pie_target?.ready === true, undefined, {
    timeout: 15_000,
  });
  await page.locator(ready).first().waitFor({ state: 'visible' });
}

async function readState(page: Page) {
  return page.evaluate(() => window.__pie_target?.getState() ?? null);
}

export type LocalAdapterOptions = {
  /** Defaults to the config URL, which defaults to http://localhost:3000 (§0). */
  baseUrl?: string;
};

// ---------------------------------------------------------------------------
// Slider: one drag
// ---------------------------------------------------------------------------

export class LocalSliderAdapter implements TargetAdapter {
  readonly name = 'local-slider';
  readonly gestures = ['drag'] as const;
  private readonly url: string;

  constructor(opts: LocalAdapterOptions = {}) {
    this.url = `${(opts.baseUrl ?? DEFAULT_TARGET_URL).replace(/\/$/, '')}/target`;
  }

  async mount(page: Page): Promise<void> {
    await mountLocal(page, this.url, '#handle');
  }

  async plan(page: Page): Promise<GestureStep[]> {
    const handle = await boxOf(page, '#handle');
    const track = await boxOf(page, '#track');
    return [
      {
        kind: 'drag',
        grab: { x: handle.x + handle.w / 2, y: handle.y + handle.h / 2 },
        grabBox: handle,
        to: {
          x: track.x + track.w - handle.w / 2 - 6,
          y: track.y + track.h / 2,
        },
        label: 'slide to the end',
      },
    ];
  }

  async readVerdict(page: Page): Promise<Verdict> {
    // A missing state is "never resolved", which is a different fact from
    // "the detector rejected it" and must not be conflated (§8.1).
    return (await readState(page))?.verdict ?? 'undetermined';
  }

  async readScore(page: Page): Promise<number | null> {
    return (await readState(page))?.score ?? null;
  }

  async readFeatures(page: Page): Promise<Record<string, number> | null> {
    return (await readState(page))?.features ?? null;
  }

  async reset(page: Page): Promise<void> {
    await page.evaluate(() => window.__pie_target?.reset());
  }
}

// ---------------------------------------------------------------------------
// Tiles: several clicks, in order
// ---------------------------------------------------------------------------

/**
 * A "click the matching tiles" challenge.
 *
 * Exists to keep the harness honest. A second target that is only a slightly
 * different slider proves nothing; this one is a *sequence* of clicks rather
 * than a single drag, so it exercises multi-step plans, the click gesture and a
 * detector that keys on inter-click timing rather than on path shape. Anything
 * the runner assumed about drags shows up here immediately.
 */
export class LocalTilesAdapter implements TargetAdapter {
  readonly name = 'local-tiles';
  readonly gestures = ['move', 'click'] as const;
  private readonly url: string;

  constructor(opts: LocalAdapterOptions = {}) {
    this.url = `${(opts.baseUrl ?? DEFAULT_TARGET_URL).replace(/\/$/, '')}/tiles`;
  }

  async mount(page: Page): Promise<void> {
    await mountLocal(page, this.url, '[data-tile]');
  }

  async plan(page: Page): Promise<GestureStep[]> {
    // The page marks which tiles are the answer; a real target would not, but a
    // red-team harness is measuring *how* the gesture looks, not whether the
    // operator can solve their own puzzle.
    const targets = await page.locator('[data-tile][data-answer="1"]').all();
    const steps: GestureStep[] = [];
    for (const t of targets) {
      await t.scrollIntoViewIfNeeded();
      const b = await t.boundingBox();
      if (!b) continue;
      const label = `tile ${await t.getAttribute('data-tile')}`;
      const box = await assertOnScreen(page, { x: b.x, y: b.y, w: b.width, h: b.height }, label);
      steps.push({
        kind: 'click',
        at: { x: box.x + box.w / 2, y: box.y + box.h / 2 },
        hitBox: box,
        label,
      });
    }
    if (steps.length === 0) throw new Error('LocalTilesAdapter: no answer tiles found');
    return steps;
  }

  async readVerdict(page: Page): Promise<Verdict> {
    return (await readState(page))?.verdict ?? 'undetermined';
  }

  async readScore(page: Page): Promise<number | null> {
    return (await readState(page))?.score ?? null;
  }

  async readFeatures(page: Page): Promise<Record<string, number> | null> {
    return (await readState(page))?.features ?? null;
  }

  async reset(page: Page): Promise<void> {
    await page.evaluate(() => window.__pie_target?.reset());
  }
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

/**
 * Targets the lab can be pointed at, by name.
 *
 * Adding a CAPTCHA is: write the adapter, register it here, and (for a local
 * one) add its app to `scripts/serve.ts`. Nothing in the runner, driver,
 * discriminator or report changes.
 */
export const ADAPTERS: Record<string, (opts: LocalAdapterOptions) => TargetAdapter> = {
  slider: (o) => new LocalSliderAdapter(o),
  tiles: (o) => new LocalTilesAdapter(o),
};

export function createAdapter(name: string, opts: LocalAdapterOptions = {}): TargetAdapter {
  const make = ADAPTERS[name];
  if (!make) {
    throw new Error(
      `Unknown target "${name}". Available: ${Object.keys(ADAPTERS).join(', ')}`,
    );
  }
  return make(opts);
}
