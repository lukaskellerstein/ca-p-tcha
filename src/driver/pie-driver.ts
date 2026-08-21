/**
 * Phase 5 — Driver (PIE §9).
 *
 * Turns a `Manifest` into actual browser input, and hands the manifest back so
 * the caller can diff intended against delivered. The driver never swallows what
 * it sent: §8.2 exists because the transport distorts the signal, and you cannot
 * measure that distortion without both sides.
 *
 * The two things that ruin a delivered gesture:
 *
 *   1. `page.mouse.move(x, y)` with default `steps` INTERPOLATES LINEARLY
 *      between the previous position and this one, inserting its own
 *      straight-line points. Every call here passes `steps: 1`.
 *   2. Each move is a CDP round trip with its own latency, so awaiting them in
 *      a loop makes delivered intervals != intended intervals. The scheduler
 *      below paces against a fixed epoch rather than sleeping a fixed delta, so
 *      latency does not accumulate.
 */

import type { CDPSession, Page } from 'playwright';
import type { CalibratedProfile, Manifest, Point } from '../types.js';
import { generateManifest } from '../core/generate.js';
import { Rng, randomSeed } from '../core/prng.js';

export type PIEDriverOptions = {
  /** Master seed. Each gesture derives its own seed from this stream. */
  seed?: string;
  /**
   * Dispatch through a raw CDP session with an explicit `timestamp` on every
   * event, instead of `page.mouse`. §8.2's fallback for when CDP latency proves
   * too noisy to pace by hand.
   */
  cdp?: boolean;
  /** Where the pointer is assumed to start. */
  startAt?: Point;
};

export type DragOptions = {
  /** Skip mouse.down/up — just trace the path. */
  noButton?: boolean;
  /**
   * Called immediately before and after the drag manifest is executed.
   *
   * The lab uses these to bracket its recorder around the drag alone: a trace
   * that also contains the approach gesture and the button dwell is not the
   * thing the manifest describes, and diffing them would measure the framing.
   */
  beforeDrag?: () => Promise<void>;
  afterDrag?: () => Promise<void>;
};

/** Milliseconds; below this a scheduled wait is spun rather than timed out. */
const SPIN_THRESHOLD_MS = 2;

export class PIEDriver {
  private readonly profile: CalibratedProfile;
  private readonly rng: Rng;
  private readonly useCdp: boolean;
  private pos: Point;
  private cdpSession: CDPSession | null = null;
  private gestureIndex = 0;

  constructor(profile: CalibratedProfile, opts: PIEDriverOptions = {}) {
    this.profile = profile;
    this.rng = new Rng(opts.seed ?? randomSeed());
    this.useCdp = opts.cdp ?? false;
    this.pos = opts.startAt ?? { x: 0, y: 0 };
  }

  /** Where the driver believes the pointer is. */
  get position(): Point {
    return { ...this.pos };
  }

  /** A fresh per-gesture seed from the driver's own stream (§7). */
  private nextSeed(): string {
    const words: string[] = [];
    for (let i = 0; i < 4; i++) words.push(this.rng.nextUint32().toString(16).padStart(8, '0'));
    this.gestureIndex++;
    return words.join('');
  }

  /** Move the pointer to `to` along a generated gesture. Returns what was sent. */
  async moveTo(page: Page, to: Point, seed?: string): Promise<Manifest> {
    const from = this.pos;
    if (Math.hypot(to.x - from.x, to.y - from.y) < 1) {
      // Nothing to imitate; a sub-pixel hop is one event, not a gesture.
      await this.dispatchMove(page, to);
      this.pos = to;
      return { samples: [{ ...to, t: 0 }], seed: seed ?? 'noop', profile_id: this.profile.metadata.profile_id, gesture: 'move' };
    }
    const manifest = generateManifest(this.profile, from, to, seed ?? this.nextSeed());
    await this.execute(page, manifest);
    return manifest;
  }

  /** Move to an element and click it, with a drawn dwell between down and up. */
  async click(page: Page, selector: string): Promise<Manifest> {
    const target = await this.pointInElement(page, selector);
    const manifest = await this.moveTo(page, target);
    await this.dwell();
    await this.mouseDown(page);
    await this.dwell();
    await this.mouseUp(page);
    return manifest;
  }

  /**
   * Grab an element and drag it by `targetOffset` (§9).
   *
   * Returns the DRAG manifest — the caller needs it to correlate a trial with
   * what was sent, and its seed reproduces the exact gesture.
   */
  async dragElement(
    page: Page,
    selector: string,
    targetOffset: Point,
    opts: DragOptions = {},
  ): Promise<Manifest> {
    const grab = await this.pointInElement(page, selector);

    // Approach the handle as its own gesture.
    await this.moveTo(page, grab);
    await this.dwell();
    if (!opts.noButton) await this.mouseDown(page);
    await this.dwell();

    const to = { x: grab.x + targetOffset.x, y: grab.y + targetOffset.y };
    const manifest = generateManifest(this.profile, grab, to, this.nextSeed());

    await opts.beforeDrag?.();
    await this.execute(page, manifest);
    await opts.afterDrag?.();

    await this.dwell();
    if (!opts.noButton) await this.mouseUp(page);
    return manifest;
  }

  /**
   * A point inside the element, offset randomly from its centre.
   *
   * Grabbing the exact geometric centre every time is itself a signature (§10),
   * and it is the cheapest one for a detector to key on.
   */
  async pointInElement(page: Page, selector: string): Promise<Point> {
    const box = await page.locator(selector).boundingBox();
    if (!box) throw new Error(`PIEDriver: selector "${selector}" has no bounding box`);
    // Stay well inside the element: a draw near the edge can miss it entirely
    // once the browser rounds coordinates.
    const jitterX = this.rng.gaussian(0, box.width / 8);
    const jitterY = this.rng.gaussian(0, box.height / 8);
    const half = 0.38;
    return {
      x: box.x + box.width / 2 + clamp(jitterX, -box.width * half, box.width * half),
      y: box.y + box.height / 2 + clamp(jitterY, -box.height * half, box.height * half),
    };
  }

  /** Execute a manifest, honouring its inter-sample timing as closely as the transport allows. */
  async execute(page: Page, manifest: Manifest): Promise<void> {
    const samples = manifest.samples;
    if (samples.length === 0) return;

    if (this.useCdp) await this.ensureCdp(page);

    // Pace against a fixed epoch. Sleeping `dt` per sample would accumulate every
    // round trip's latency and stretch the gesture.
    const epoch = performance.now();
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const due = epoch + s.t;
      await waitUntil(due);
      await this.dispatchMove(page, s, due);
      this.pos = { x: s.x, y: s.y };
    }
  }

  private async ensureCdp(page: Page): Promise<void> {
    if (this.cdpSession) return;
    this.cdpSession = await page.context().newCDPSession(page);
  }

  private async dispatchMove(page: Page, p: Point, dueMs?: number): Promise<void> {
    if (this.useCdp && this.cdpSession) {
      await this.cdpSession.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: p.x,
        y: p.y,
        // TimeSinceEpoch, seconds. Giving the browser the intended instant is
        // the whole point of the CDP path: the page then stamps the event with
        // our clock instead of with whenever the message happened to arrive.
        timestamp: (dueMs !== undefined ? timeOriginPlus(dueMs) : Date.now()) / 1000,
        buttons: this.buttonsDown ? 1 : 0,
      });
      return;
    }
    // steps: 1 — never let Playwright interpolate (§8.2).
    await page.mouse.move(p.x, p.y, { steps: 1 });
  }

  private buttonsDown = false;

  private async mouseDown(page: Page): Promise<void> {
    this.buttonsDown = true;
    if (this.useCdp && this.cdpSession) {
      await this.cdpSession.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: this.pos.x,
        y: this.pos.y,
        button: 'left',
        buttons: 1,
        clickCount: 1,
      });
      return;
    }
    await page.mouse.down();
  }

  private async mouseUp(page: Page): Promise<void> {
    this.buttonsDown = false;
    if (this.useCdp && this.cdpSession) {
      await this.cdpSession.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: this.pos.x,
        y: this.pos.y,
        button: 'left',
        buttons: 0,
        clickCount: 1,
      });
      return;
    }
    await page.mouse.up();
  }

  /** A drawn dwell, from the profile's pause distribution (§9). */
  private async dwell(): Promise<void> {
    const d = this.profile.pauses.duration_ms;
    const ms = d.mu > 0 ? this.rng.normal(d, 25, 600) : this.rng.uniform(40, 140);
    await sleep(ms);
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

/**
 * Wait until `performance.now()` reaches `due`.
 *
 * setTimeout's resolution is ~1 ms at best and it overshoots, so the last
 * couple of milliseconds are spun. Sample intervals are ~8 ms; missing them by
 * 2 ms would put a visible artefact into the delivered timing, and the delivery
 * check would then be measuring the scheduler.
 */
async function waitUntil(due: number): Promise<void> {
  const gap = due - performance.now();
  if (gap <= 0) return;
  if (gap > SPIN_THRESHOLD_MS) {
    await sleep(gap - SPIN_THRESHOLD_MS);
  }
  while (performance.now() < due) {
    /* spin for the final sliver */
  }
}

/** Convert a `performance.now()` instant to wall-clock ms since the Unix epoch. */
function timeOriginPlus(perfMs: number): number {
  return performance.timeOrigin + perfMs;
}
