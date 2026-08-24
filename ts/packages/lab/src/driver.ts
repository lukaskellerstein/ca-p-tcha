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

import type {
  CalibratedProfile,
  GestureKind,
  Manifest,
  Point,
  TypedKey,
  TypingManifest,
  TypingProfile,
} from '@pie/core';
import { generateManifest, generateTyping, Rng, randomSeed, roboticTyping } from '@pie/core';
import type { CDPSession, Page } from 'playwright';

/**
 * Calibrated profiles by gesture kind.
 *
 * A drag and a pointer move are not the same gesture, and a target that mixes
 * them should be driven by a profile fitted for each. Where one is missing the
 * driver falls back to whatever it has, and the lab says so in the report
 * rather than quietly pretending a drag profile describes a move.
 */
export type ProfileSet = Partial<Record<GestureKind, CalibratedProfile>>;

function isProfile(p: CalibratedProfile | ProfileSet): p is CalibratedProfile {
  return typeof (p as CalibratedProfile).metadata?.profile_id === 'string';
}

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
  /**
   * Behave like an unsophisticated automation script rather than a hand: click
   * exact element centres and use a fixed delay between actions.
   *
   * Used by the negative control (§8.5). Swapping only the *path* generator is
   * not a robot — it leaves PIE's randomised grab points and drawn dwells in
   * place, so on a click-driven target it trips one detector rule out of five
   * and sails through. A naive script gets all of it wrong at once, which is
   * what makes it the baseline the lab must be able to catch.
   */
  naive?: boolean;
  /**
   * The keystroke profile (spec 03 §4.1).
   *
   * Optional because most targets never type. A target that does and is given
   * no typing profile is a configuration error rather than something to paper
   * over with a default: `typeInto` throws instead of inventing a rhythm, since
   * an invented one would be reported as a measured human distribution.
   */
  typing?: TypingProfile;
};

/**
 * Called immediately before and after a gesture's manifest is executed.
 *
 * The lab uses these to bracket its recorder around one gesture alone: a trace
 * that also contains the approach and the button dwell is not the thing the
 * manifest describes, and diffing them would measure the framing.
 */
export type StepHooks = {
  beforeGesture?: () => Promise<void>;
  afterGesture?: () => Promise<void>;
};

export type DragOptions = StepHooks & {
  /** Skip mouse.down/up — just trace the path. */
  noButton?: boolean;
  /** Waypoints the path must pass through (spec 03 §4.2). */
  via?: readonly Point[];
};

/** Hooks bracketing a typed field, so the page's key recording covers it alone. */
export type TypeOptions = StepHooks & {
  /** Deliver at a fixed interval with no corrections — the negative control. */
  robotic?: boolean;
};

/** Milliseconds; below this a scheduled wait is spun rather than timed out. */
const SPIN_THRESHOLD_MS = 2;

/** The fixed delay a naive automation script leaves between actions. */
const NAIVE_DWELL_MS = 60;

export class PIEDriver {
  /** The profile used when no gesture-specific one was supplied. */
  private readonly profile: CalibratedProfile;
  private readonly profiles: ProfileSet;
  private readonly rng: Rng;
  private readonly useCdp: boolean;
  private readonly naive: boolean;
  private readonly typing?: TypingProfile;
  private pos: Point;
  private cdpSession: CDPSession | null = null;
  private gestureIndex = 0;

  constructor(profile: CalibratedProfile | ProfileSet, opts: PIEDriverOptions = {}) {
    const set: ProfileSet = isProfile(profile) ? { [profile.metadata.gesture]: profile } : profile;
    const fallback = isProfile(profile) ? profile : (set.drag ?? set.move ?? set.click);
    if (!fallback) throw new Error('PIEDriver: needs at least one calibrated profile');
    this.profile = fallback;
    this.profiles = set;
    this.rng = new Rng(opts.seed ?? randomSeed());
    this.useCdp = opts.cdp ?? false;
    this.naive = opts.naive ?? false;
    this.typing = opts.typing;
    this.pos = opts.startAt ?? { x: 0, y: 0 };
  }

  /** Which gesture kinds this driver has a profile of its own for. */
  get gestureKinds(): GestureKind[] {
    return (Object.keys(this.profiles) as GestureKind[]).filter((k) => this.profiles[k]);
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
      return {
        samples: [{ ...to, t: 0 }],
        seed: seed ?? 'noop',
        profile_id: this.profile.metadata.profile_id,
        gesture: 'move',
      };
    }
    const manifest = this.makeGesture(from, to, seed ?? this.nextSeed(), 'move');
    await this.execute(page, manifest);
    return manifest;
  }

  /** Move to an element and click it, with a drawn dwell between down and up. */
  async click(page: Page, selector: string): Promise<Manifest> {
    return this.clickAt(page, await this.pointInElement(page, selector));
  }

  /**
   * Click a resolved point. The point-based twin of `click`, so a caller that
   * already knows the coordinates — an adapter's plan, say — never has to
   * invent a selector for the driver's benefit.
   */
  async clickAt(page: Page, at: Point, opts: StepHooks = {}): Promise<Manifest> {
    await opts.beforeGesture?.();
    const manifest = await this.moveTo(page, at);
    await opts.afterGesture?.();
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
    return this.dragFrom(
      page,
      grab,
      { x: grab.x + targetOffset.x, y: grab.y + targetOffset.y },
      opts,
    );
  }

  /**
   * Drag between two resolved points. The point-based twin of `dragElement`.
   *
   * Everything the runner drives goes through here, so the runner never needs a
   * selector — which is what stops it from silently assuming the challenge has
   * a `#handle`.
   */
  async dragFrom(page: Page, grab: Point, to: Point, opts: DragOptions = {}): Promise<Manifest> {
    // Approach the handle as its own gesture.
    await this.moveTo(page, grab);
    await this.dwell();
    if (!opts.noButton) await this.mouseDown(page);
    await this.dwell();

    const manifest = this.makeGesture(grab, to, this.nextSeed(), 'drag', { via: opts.via });

    await opts.beforeGesture?.();
    await this.execute(page, manifest);

    // Pause, release, THEN stop the recorder.
    //
    // The hook is a `page.evaluate` round trip, and with it in the old position
    // it sat between the last move and the button coming up — inside the very
    // interval a page measures as "how long did they hold still before letting
    // go". It cost ~60 ms, which is not a rounding error against a feature
    // whose bound is 120: measured on `/puzzle`, the negative control's fixed
    // 60 ms dwell reached the page as 114-124 ms and cleared the rule that
    // exists to catch it, taking the control's flag rate to 0/20. The gap now
    // contains the dwell and nothing else.
    //
    // Safe for the delivery check (§8.2) even though the recorder now also sees
    // the pointerup: it is a stationary sample after the motion ends, and
    // `compareDelivery` runs `trimToMovement` first, which drops it.
    await this.dwell();
    if (!opts.noButton) await this.mouseUp(page);
    await opts.afterGesture?.();
    return manifest;
  }

  /**
   * Focus a field and type `text` with human keystroke timing (spec 03 §4.1).
   *
   * The click that focuses the field is a gesture in its own right and is
   * delivered as one; the hooks bracket the *typing* alone, because that is what
   * the keystroke recorder is being asked to read back.
   *
   * Returns the typing manifest so the caller can diff intended against
   * delivered — the same closed-loop rule the pointer side follows, and for the
   * same reason: CDP delivery is not lossless, and a run that assumes it is
   * measures the transport.
   */
  async typeInto(
    page: Page,
    at: Point,
    text: string,
    opts: TypeOptions = {},
  ): Promise<TypingManifest> {
    await this.moveTo(page, at);
    await this.dwell();
    await this.mouseDown(page);
    await this.dwell();
    await this.mouseUp(page);

    const robotic = opts.robotic ?? this.naive;
    const manifest = robotic ? roboticTyping(text) : this.makeTyping(text, this.nextSeed());

    await opts.beforeGesture?.();
    await this.executeTyping(page, manifest);
    await opts.afterGesture?.();
    return manifest;
  }

  /** Dispatch a typing manifest, pacing against a fixed epoch as `execute` does. */
  async executeTyping(page: Page, manifest: TypingManifest): Promise<void> {
    if (manifest.keys.length === 0) return;
    if (this.useCdp) await this.ensureCdp(page);

    // Presses and releases interleave — a fast hand rolls one key over the
    // next — so the two edges are merged into one ordered timeline rather than
    // being emitted key by key. Doing it per key would serialise the rollover
    // out of existence, which is one of the things a detector looks for.
    type Edge = { at: number; key: string; down: boolean };
    const edges: Edge[] = [];
    for (const k of manifest.keys) {
      edges.push({ at: k.downMs, key: k.key, down: true });
      edges.push({ at: k.upMs, key: k.key, down: false });
    }
    edges.sort((a, b) => a.at - b.at);

    const epoch = performance.now();
    for (const e of edges) {
      await waitUntil(epoch + e.at);
      await this.dispatchKey(page, e.key, e.down);
    }
  }

  private async dispatchKey(page: Page, key: string, down: boolean): Promise<void> {
    if (this.useCdp && this.cdpSession) {
      const printable = key.length === 1;
      await this.cdpSession.send('Input.dispatchKeyEvent', {
        // `keyDown` with `text` is what actually inserts a character; a
        // non-printable key must be `rawKeyDown` or Chromium ignores it.
        type: down ? (printable ? 'keyDown' : 'rawKeyDown') : 'keyUp',
        key,
        code: codeFor(key),
        windowsVirtualKeyCode: virtualKeyCode(key),
        ...(down && printable ? { text: key, unmodifiedText: key } : {}),
      });
      return;
    }
    if (down) await page.keyboard.down(key);
    else await page.keyboard.up(key);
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
    return this.pointInBox({ x: box.x, y: box.y, w: box.width, h: box.height });
  }

  /**
   * A point inside a box, offset randomly from its centre (§10).
   *
   * Takes a box rather than a selector so an adapter that already resolved its
   * own geometry can use it — the driver should not be querying the DOM on
   * behalf of a caller that knows better.
   */
  pointInBox(box: { x: number; y: number; w: number; h: number }): Point {
    // A naive script aims at the middle of the element, every time (§10).
    if (this.naive) return { x: box.x + box.w / 2, y: box.y + box.h / 2 };
    // Stay well inside the element: a draw near the edge can miss it entirely
    // once the browser rounds coordinates.
    const jitterX = this.rng.gaussian(0, box.w / 8);
    const jitterY = this.rng.gaussian(0, box.h / 8);
    const half = 0.38;
    return {
      x: box.x + box.w / 2 + clamp(jitterX, -box.w * half, box.w * half),
      y: box.y + box.h / 2 + clamp(jitterY, -box.h * half, box.h * half),
    };
  }

  /**
   * Build one gesture's manifest.
   *
   * Overridable seam: the negative control (§8.5) swaps this for a straight
   * constant-velocity path so that it travels the *same plan* through the
   * *same driver*, and the only difference measured is the motion itself.
   */
  makeGesture: (
    from: Point,
    to: Point,
    seed: string,
    kind: GestureKind,
    opts?: { via?: readonly Point[] },
  ) => Manifest = (from, to, seed, kind, opts) =>
    generateManifest(this.profileFor(kind), from, to, seed, { via: opts?.via });

  /**
   * Build one typed field's manifest.
   *
   * The typing counterpart of `makeGesture`, added by spec 04 §3.2 because
   * `typeInto` used to hardcode a two-arm branch — modelled or robotic — with
   * no room for a third. The stand-in arm needs exactly that third slot, and a
   * calibration reference generated by the engine under test is circular
   * (spec 04 §3.2), so the seam is the whole point rather than tidiness.
   *
   * The "no typing profile" guard lives *here*, in the default, rather than in
   * `typeInto`: an override supplies its own rhythm and has no profile to
   * check, so a guard on the caller would reject the very arm this seam exists
   * to admit.
   */
  makeTyping: (text: string, seed: string) => TypingManifest = (text, seed) => {
    if (!this.typing) {
      throw new Error(
        'PIEDriver: this plan types, but no typing profile was supplied. Pass ' +
          '`typing` (data/profiles/*.typing.json) or run the robotic arm. Inventing a ' +
          'keystroke rhythm here would be reported as a measured human distribution.',
      );
    }
    return generateTyping(this.typing, text, seed);
  };

  /** The calibrated profile for a gesture kind, with the documented fallback. */
  profileFor(kind: GestureKind): CalibratedProfile {
    return this.profiles[kind] ?? this.profile;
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
    // A naive script sleeps a constant amount between actions.
    if (this.naive) {
      await sleep(NAIVE_DWELL_MS);
      return;
    }
    const d = this.profile.pauses.duration_ms;
    const ms = d.mu > 0 ? this.rng.normal(d, 25, 600) : this.rng.uniform(40, 140);
    await sleep(ms);
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * `code` and virtual key code for the keys these challenges type.
 *
 * Chromium ignores a key event whose `windowsVirtualKeyCode` is wrong for its
 * `key` — the page sees nothing and the field stays empty, which presents as "the
 * challenge did not accept the answer" rather than as a delivery bug. Only the
 * printable ASCII the local families use, plus Backspace, is covered; anything
 * else falls back to the character itself, which is right for letters and
 * digits.
 */
function codeFor(key: string): string {
  if (key === 'Backspace') return 'Backspace';
  if (key === ' ') return 'Space';
  if (/^[a-zA-Z]$/.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  return key;
}

function virtualKeyCode(key: string): number {
  if (key === 'Backspace') return 8;
  if (key === ' ') return 32;
  if (/^[a-zA-Z]$/.test(key)) return key.toUpperCase().charCodeAt(0);
  if (/^[0-9]$/.test(key)) return key.charCodeAt(0);
  return key.length === 1 ? key.charCodeAt(0) : 0;
}

export type { TypedKey };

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
