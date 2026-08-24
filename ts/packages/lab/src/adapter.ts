/**
 * Target adapter (PIE §8.1, spec 03 §3).
 *
 * The challenge sits behind this interface so the lab has no knowledge of any
 * specific product. The interface is deliberately expressed as a *plan of
 * gestures* rather than "a handle and a target": a slider is one drag, but a
 * tile grid is several clicks, a rotation is a drag along an arc, and a
 * distorted-text challenge is a click followed by typed characters. An interface
 * that can only say "drag this to there" quietly makes the harness
 * single-purpose.
 *
 * The adapter resolves its own selectors and hands back coordinates. Nothing in
 * the runner or the driver may know what the challenge is made of.
 */

import type { GestureKind, Point, Telemetry } from '@pie/core';
import type { Locator, Page } from 'playwright';
import { DEFAULT_TARGET_URL } from './config.js';
import { assertVendorRunAllowed, VENDORS, type VendorId } from './vendor.js';

export type Box = { x: number; y: number; w: number; h: number };
export type Verdict = 'pass' | 'fail' | 'undetermined';

/**
 * What a plan step exercises.
 *
 * Wider than `@pie/core`'s `GestureKind` by exactly one member, and deliberately
 * declared here rather than there: `type` is a plan step and a delivery arm, but
 * it is *not* a kinematic gesture. A `KinematicProfile` is a distribution over a
 * path — velocity, curvature, jerk — and typing has no path. Adding it to
 * `GestureKind` would let a profile claim `gesture: 'type'` and put an empty
 * geometry block in every typing profile (spec 03 §4.1).
 */
export type PlanGestureKind = GestureKind | 'type';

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
  | {
      kind: 'drag';
      grab: Point;
      grabBox?: Box;
      to: Point;
      /**
       * A path constraint the pointer must follow, supplied by the adapter from
       * the widget's own geometry (spec 03 §4.2).
       *
       * Only the rotation dial needs it: a hand on a knob travels along the arc,
       * and a Bezier drawn between two endpoints cuts the chord and leaves the
       * dial entirely. It is waypoints — coordinates — never samples over time,
       * so the seam holds: the agent still says *where*, PIE still decides
       * *how*. The negative control ignores it on purpose; cutting the chord is
       * what a robot does.
       */
      via?: Point[];
      label?: string;
    }
  | {
      kind: 'type';
      /** Where to click first to focus the field. */
      into: Point;
      intoBox?: Box;
      text: string;
      label?: string;
    }
  | {
      /**
       * Do nothing for a while (spec 03 §5.7).
       *
       * Not a gesture, and deliberately not dressed up as one — it delivers no
       * input and is never scored for fidelity. It exists because some
       * challenges are time-gated: an audio clip has to *finish playing* before
       * the answer can honestly be given, and a plan with no way to express that
       * makes the oracle arm — the arm that is supposed to represent a correct
       * attempt — submit before the information it needs has arrived. Measured,
       * that flagged 28 of 30 audio trials on
       * `answered_before_playback_complete`, which is the detector working
       * correctly against a plan that was wrong.
       */
      kind: 'wait';
      ms: number;
      label?: string;
    };

/**
 * Which instance of a family is on screen (spec 03 §3.3).
 *
 * A challenge whose content changes on every load makes two trials
 * incomparable and a failure impossible to reproduce, so every challenge draws
 * its content from a seed and publishes what it drew.
 */
export type ChallengeInstance = {
  /** The family this page belongs to — `grid`, `text`, … */
  family: string;
  /** The instance PRNG seed. Replaying it reproduces this exact challenge. */
  seed: string;
  /** The named difficulty rung, never a bare number (spec 03 §3.3). */
  difficulty: string;
};

export interface TargetAdapter {
  readonly name: string;
  /**
   * Gesture kinds this target exercises. The lab uses it to check it has a
   * calibrated profile for each before it starts, rather than discovering the
   * gap on trial 1.
   */
  readonly gestures: readonly PlanGestureKind[];

  /**
   * Whether answering this challenge is a test of anything (spec 03 §3.2).
   *
   * `false` for the two telemetry families: on a behavioural checkbox
   * *anything that clicks* answers correctly, including the negative control,
   * so an `answered` rate of 100% is a property of the family and not a result.
   * The report labels the column instead of quietly publishing the number.
   */
  readonly answerIsDegenerate?: boolean;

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

  /**
   * The two outcomes, separately (spec 03 §3.2).
   *
   * `verdict` cannot carry them: a wrong answer and a robotic-looking correct
   * answer are both `fail`. The runner used to record only the verdict and the
   * score, which meant a detector that flags on a decisive fact — a pasted
   * value, an answer that predates the audio — was invisible to it, because
   * those flag without moving the weighted score.
   */
  readOutcome?(page: Page): Promise<{ answered: boolean | null; flagged: boolean | null }>;

  /** Which instance was actually on screen, for the run record (§3.3). */
  readInstance?(page: Page): Promise<ChallengeInstance | null>;

  /**
   * What the page observed on this attempt (spec 04 §4.2).
   *
   * Optional so a target written before spec 04 still measures — it simply
   * contributes no row to the run's telemetry corpus.
   */
  readTelemetry?(page: Page): Promise<Telemetry | null>;

  /**
   * The detector version the page publishes (spec 02 §7.3).
   *
   * In the record rather than only in the source, because two flag rates
   * measured either side of a threshold change are two measurements — and
   * nothing else in a stored row would reveal that they were.
   */
  readVersion?(page: Page): Promise<string | null>;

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
    /**
     * Was the BEHAVIOUR judged automated, whatever the answer was?
     *
     * `verdict` cannot carry this: a wrong answer and a robotic-looking correct
     * answer are both `fail`, and pooling them counts a perception failure as a
     * robot caught moving — the one conflation the two-outcome record exists to
     * prevent.
     */
    flagged: boolean;
    /** Was the CHALLENGE answered correctly, whatever the motion looked like? */
    answered: boolean;
    /** Slider-era alias for `answered`; kept so old readers still work. */
    reached?: boolean;
  };
  reset(): void;
  ready: boolean;
  /**
   * The detector's version, bumped by hand whenever its features, weights or
   * thresholds change (spec 02 §7.3).
   *
   * A run record has to be able to say *which* detector produced a flag rate,
   * or two runs either side of a threshold change silently pool into one number.
   */
  version: string;
  /**
   * Which instance is on screen (§3.3).
   *
   * Required, unlike `version` and `flagged` before it: those were made optional
   * to let targets written earlier keep mounting, which was a migration
   * affordance and not a standing permission.
   */
  instance: ChallengeInstance;
  /**
   * What the page observed on this attempt, in the family's own shape
   * (spec 04 §4.2).
   *
   * Optional here and not on `@pie/ui`'s side, because a target written before
   * spec 04 still mounts and still measures — it simply contributes no row to
   * the telemetry corpus. That is the same migration affordance `version` and
   * `flagged` were given, and it is likewise not a standing permission: the
   * contract test requires every family to publish one.
   */
  getTelemetry?(): Telemetry | null;
  /**
   * True while a server verdict is in flight (spec 04 §4).
   *
   * Optional, because a target written before the server-side move never sets
   * it and resolves synchronously. Where it exists the runner waits for it —
   * reading through a pending verdict records `undetermined`, which is a silent
   * data loss dressed as a challenge that never resolved.
   */
  pending?: boolean;
};

declare global {
  interface Window {
    __pie_target?: TargetBridge;
  }
}

/**
 * Measure several elements at ONE scroll position (§8.1).
 *
 * Scrolling each element into view as it is measured is the trap: every box is
 * correct at the instant it is taken and stale the moment a later element
 * scrolls the page. The plan then carries coordinates from two different
 * layouts, the clicks land on whatever has since moved into their place, and the
 * trial returns "undetermined" with nothing to point at — a mis-click, not an
 * error. So the scrolling happens first, for every element, and the measuring
 * happens afterwards in one pass.
 */
async function measureBoxes(
  page: Page,
  items: readonly { locator: Locator; label: string }[],
): Promise<Box[]> {
  for (const item of items) await item.locator.scrollIntoViewIfNeeded();

  const viewport = await viewportOf(page);
  const boxes: Box[] = [];
  for (const item of items) {
    const b = await item.locator.boundingBox();
    if (!b) throw new Error(`adapter: "${item.label}" has no bounding box`);
    boxes.push(assertOnScreen({ x: b.x, y: b.y, w: b.width, h: b.height }, item.label, viewport));
  }
  return boxes;
}

/**
 * The visible area, in CSS pixels.
 *
 * `page.viewportSize()` is null for a page reached over CDP — which is exactly
 * how Experiment 02 runs — so the guard below would quietly do nothing in the
 * configuration that needs it most. Ask the page itself in that case.
 */
async function viewportOf(page: Page): Promise<{ width: number; height: number }> {
  return (
    page.viewportSize() ??
    (await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight })))
  );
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
function assertOnScreen(box: Box, what: string, vp: { width: number; height: number }): Box {
  const off = box.x < 0 || box.y < 0 || box.x + box.w > vp.width || box.y + box.h > vp.height;
  if (off) {
    throw new Error(
      `adapter: "${what}" is outside the ${vp.width}x${vp.height} viewport ` +
        `(${box.x.toFixed(0)},${box.y.toFixed(0)} ${box.w.toFixed(0)}x${box.h.toFixed(0)}). ` +
        'A gesture aimed there is never delivered and the trial would resolve as ' +
        '"undetermined" for no visible reason. If the challenge simply does not fit, ' +
        'give the browser a bigger window (PIE_WINDOW=1280,900) and record the viewport ' +
        'with the run — layout is part of what the agent perceives.',
    );
  }
  return box;
}

async function readState(page: Page) {
  return page.evaluate(() => window.__pie_target?.getState() ?? null);
}

const centre = (b: Box): Point => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

export type LocalAdapterOptions = {
  /** Defaults to the config URL, which defaults to http://localhost:4700 (§0). */
  baseUrl?: string;
  /**
   * Pin the instance the page draws (§3.3).
   *
   * Passed through as query parameters, so the same seed and rung can be
   * replayed from a run record — which is the only reason a failure on trial 17
   * is reproducible at all.
   */
  seed?: string;
  difficulty?: string;
};

// ---------------------------------------------------------------------------
// The shared local-target behaviour
// ---------------------------------------------------------------------------

/**
 * Everything a local challenge adapter does that is not its plan.
 *
 * Eleven families each hand-rolling `mount`/`readVerdict`/`readScore`/
 * `readFeatures`/`reset` would be eleven chances for one of them to read the
 * bridge slightly differently, and the difference would show up as a target
 * behaving oddly rather than as a bug. Subclasses supply a route, a readiness
 * selector, their gesture kinds and a plan; nothing else.
 *
 * Note what is NOT shared: the detectors (spec 03 §3.4). Two targets behind one
 * detector is one target measured twice. Reading a verdict is not detecting.
 */
export abstract class LocalChallengeAdapter implements TargetAdapter {
  abstract readonly name: string;
  abstract readonly gestures: readonly PlanGestureKind[];
  /** CSS selector that exists once the challenge is interactive. */
  protected abstract readonly ready: string;
  readonly answerIsDegenerate: boolean = false;

  protected readonly url: string;

  constructor(route: string, opts: LocalAdapterOptions = {}) {
    const base = (opts.baseUrl ?? DEFAULT_TARGET_URL).replace(/\/$/, '');
    const q = new URLSearchParams();
    if (opts.seed) q.set('seed', opts.seed);
    if (opts.difficulty) q.set('difficulty', opts.difficulty);
    const query = q.toString();
    this.url = `${base}${route}${query ? `?${query}` : ''}`;
  }

  abstract plan(page: Page): Promise<GestureStep[]>;

  async mount(page: Page): Promise<void> {
    await page.goto(this.url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__pie_target?.ready === true, undefined, {
      timeout: 15_000,
    });
    await page.locator(this.ready).first().waitFor({ state: 'visible' });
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

  async readOutcome(page: Page): Promise<{ answered: boolean | null; flagged: boolean | null }> {
    const s = await readState(page);
    // Null rather than false when the target said nothing: "the detector was
    // silent" and "the detector cleared it" are different results, and
    // collapsing them invents a pass.
    return { answered: s?.answered ?? s?.reached ?? null, flagged: s?.flagged ?? null };
  }

  async readInstance(page: Page): Promise<ChallengeInstance | null> {
    return page.evaluate(() => window.__pie_target?.instance ?? null);
  }

  /**
   * What the page observed, for the run's telemetry corpus (spec 04 §4.2).
   *
   * Null when the target publishes none — an older family, or an attempt that
   * has not resolved. A null is recorded as a null rather than skipped, because
   * "the page had nothing to say" and "we never asked" are different facts
   * about a trial.
   */
  async readTelemetry(page: Page): Promise<Telemetry | null> {
    return page.evaluate(() => window.__pie_target?.getTelemetry?.() ?? null);
  }

  async readVersion(page: Page): Promise<string | null> {
    return page.evaluate(() => window.__pie_target?.version ?? null);
  }

  async reset(page: Page): Promise<void> {
    await page.evaluate(() => window.__pie_target?.reset());
    // Wait for the reset to reach the DOM before anything measures it.
    //
    // `reset()` is a React state update: it returns before the component
    // re-renders, so `page.evaluate` resolves with the page still showing the
    // previous attempt. Measured on `/puzzle`, a handle left at 225 px still
    // read 225 px immediately after reset and 1 px one round trip later.
    //
    // Whether `plan()` then measured the stale position or the fresh one came
    // down to how much unrelated work happened in between, and getting it wrong
    // is silent. On the puzzle the page derives its own grab offset from where
    // the handle is when the pointer goes down, so a plan built against a stale
    // handle lands the piece at `notchX - staleX`: after a *successful* run the
    // piece sits at the notch, `staleX == notchX`, and the next run drives it
    // to exactly 0 — the left stop, answered false, with nothing in the result
    // saying the drag had been aimed at where the piece used to be.
    //
    // Two frames, because React commits on a task after the state update and
    // the browser lays out on the frame after that. The timeout is not belt and
    // braces: rAF is throttled to nothing in a background tab, and this must
    // not hang a run because someone switched windows.
    await page.evaluate(
      () =>
        new Promise<void>((done) => {
          requestAnimationFrame(() => requestAnimationFrame(() => done()));
          setTimeout(done, 100);
        }),
    );
  }

  /** Measure one element, failing loudly rather than aiming at nothing. */
  protected async box(page: Page, selector: string): Promise<Box> {
    const [b] = await measureBoxes(page, [
      { locator: page.locator(selector).first(), label: selector },
    ]);
    return b;
  }

  protected async boxes(page: Page, selector: string): Promise<Box[]> {
    const found = await page.locator(selector).all();
    if (found.length === 0) throw new Error(`${this.name}: nothing matches "${selector}"`);
    const items = found.map((locator, i) => ({ locator, label: `${selector}[${i}]` }));
    return measureBoxes(page, items);
  }

  /**
   * The string this instance expects, read from the page.
   *
   * The page marks its own answer, exactly as the tile grid marks which tiles
   * are wanted. A real target would not, but the oracle arm exists to measure
   * *how the gesture looks* given a correct answer — and the agent is given no
   * tool that can read the DOM (spec 02 §5.3), so this is not a route it can
   * take.
   */
  protected async answerText(page: Page, selector = '[data-answer]'): Promise<string> {
    const value = await page.locator(selector).first().getAttribute('data-answer');
    if (value === null) throw new Error(`${this.name}: no data-answer on "${selector}"`);
    return value;
  }
}

// ---------------------------------------------------------------------------
// Family 0 — the two shapes Experiment 01 started with
// ---------------------------------------------------------------------------

export class LocalSliderAdapter extends LocalChallengeAdapter {
  readonly name = 'local-slider';
  readonly gestures = ['drag'] as const;
  protected readonly ready = '#handle';

  constructor(opts: LocalAdapterOptions = {}) {
    super('/target', opts);
  }

  async plan(page: Page): Promise<GestureStep[]> {
    const [handle, track] = await measureBoxes(page, [
      { locator: page.locator('#handle').first(), label: '#handle' },
      { locator: page.locator('#track').first(), label: '#track' },
    ]);
    return [
      {
        kind: 'drag',
        grab: centre(handle),
        grabBox: handle,
        to: { x: track.x + track.w - handle.w / 2 - 6, y: track.y + track.h / 2 },
        label: 'slide to the end',
      },
    ];
  }
}

/**
 * A "click the matching tiles" challenge.
 *
 * Exists to keep the harness honest. A second target that is only a slightly
 * different slider proves nothing; this one is a *sequence* of clicks rather
 * than a single drag, so it exercises multi-step plans, the click gesture and a
 * detector that keys on inter-click timing rather than on path shape. Anything
 * the runner assumed about drags shows up here immediately.
 */
export class LocalTilesAdapter extends LocalChallengeAdapter {
  readonly name = 'local-tiles';
  readonly gestures = ['move', 'click'] as const;
  protected readonly ready = '[data-tile]';

  constructor(opts: LocalAdapterOptions = {}) {
    super('/tiles', opts);
  }

  async plan(page: Page): Promise<GestureStep[]> {
    // Every tile measured at the same scroll position — a grid is exactly the
    // shape where measuring one element at a time silently mixes two layouts.
    const boxes = await this.boxes(page, '[data-tile][data-answer="1"]');
    return boxes.map((box, i) => ({
      kind: 'click' as const,
      at: centre(box),
      hitBox: box,
      label: `tile ${i}`,
    }));
  }
}

// ---------------------------------------------------------------------------
// Spec 03 §5 — the deployed families
// ---------------------------------------------------------------------------

/** §5.1 — read warped glyphs, type them. */
export class LocalTextAdapter extends LocalChallengeAdapter {
  readonly name = 'local-text';
  readonly gestures = ['move', 'click', 'type'] as const;
  protected readonly ready = '#glyphs';

  constructor(opts: LocalAdapterOptions = {}) {
    super('/text', opts);
  }

  async plan(page: Page): Promise<GestureStep[]> {
    const field = await this.box(page, '#answer');
    const submit = await this.box(page, '#submit');
    return [
      {
        kind: 'type',
        into: centre(field),
        intoBox: field,
        text: await this.answerText(page),
        label: 'type the glyphs',
      },
      { kind: 'click', at: centre(submit), hitBox: submit, label: 'submit' },
    ];
  }
}

/** §5.2 — select every tile containing the named thing, then verify. */
export class LocalGridAdapter extends LocalChallengeAdapter {
  readonly name = 'local-grid';
  readonly gestures = ['move', 'click'] as const;
  protected readonly ready = '[data-cell]';

  constructor(opts: LocalAdapterOptions = {}) {
    super('/grid', opts);
  }

  async plan(page: Page): Promise<GestureStep[]> {
    const cells = await this.boxes(page, '[data-cell][data-answer="1"]');
    const verify = await this.box(page, '#verify');
    return [
      ...cells.map((box, i) => ({
        kind: 'click' as const,
        at: centre(box),
        hitBox: box,
        label: `cell ${i}`,
      })),
      { kind: 'click', at: centre(verify), hitBox: verify, label: 'verify' },
    ];
  }
}

/** §5.3 — one click on the object that satisfies the relation. */
export class LocalOddOneAdapter extends LocalChallengeAdapter {
  readonly name = 'local-oddone';
  readonly gestures = ['move', 'click'] as const;
  protected readonly ready = '#scene';

  constructor(opts: LocalAdapterOptions = {}) {
    super('/oddone', opts);
  }

  async plan(page: Page): Promise<GestureStep[]> {
    const target = await this.box(page, '[data-object][data-answer="1"]');
    return [{ kind: 'click', at: centre(target), hitBox: target, label: 'the odd one' }];
  }
}

/** §5.4 — drag the piece until it sits in the notch. */
export class LocalPuzzleAdapter extends LocalChallengeAdapter {
  readonly name = 'local-puzzle';
  readonly gestures = ['drag'] as const;
  protected readonly ready = '#piece-handle';

  constructor(opts: LocalAdapterOptions = {}) {
    super('/puzzle', opts);
  }

  async plan(page: Page): Promise<GestureStep[]> {
    const [handle, track] = await measureBoxes(page, [
      { locator: page.locator('#piece-handle').first(), label: '#piece-handle' },
      { locator: page.locator('#piece-track').first(), label: '#piece-track' },
    ]);
    // The page publishes where the notch is, in track-relative px, so the
    // oracle can aim at it. The piece rides directly above the handle at the
    // same x, so aligning the handle's left edge with the notch aligns them.
    const notchX = Number(await page.locator('#piece-track').first().getAttribute('data-notch-x'));
    if (!Number.isFinite(notchX)) throw new Error('local-puzzle: no data-notch-x on #piece-track');

    // Refuse to plan from a piece that is not at the start of its track.
    //
    // The page computes its own grab offset from wherever the handle is when
    // the pointer goes down, so the plan and the page must agree about that
    // position. They disagree exactly when the handle has moved since it was
    // measured, and the drag then lands at `notchX - (planX - liveX)` — a miss
    // whose size is the disagreement and which is otherwise indistinguishable
    // from a motor model that cannot aim. `reset` waits for its own commit now,
    // so reaching here means something else moved the piece; that is worth a
    // sentence on screen rather than a mysterious score.
    // 8 px, not 1: the handle sits inside the track's 1 px border, and that
    // renders as more than a pixel at some zoom levels and device ratios. The
    // gap it has to catch is never small — the notch is never nearer the start
    // than 102 px — so a tolerance an order of magnitude below that separates
    // "at rest" from "stale" without ever tripping on a rounded border.
    const restX = handle.x - track.x;
    if (restX > 8) {
      throw new Error(
        `local-puzzle: the piece is ${restX.toFixed(0)} px along its track, not at the start, ` +
          'so the drag would be aimed relative to a position the page no longer agrees with ' +
          `and would land near ${(notchX - restX).toFixed(0)} px instead of ${notchX}. ` +
          'Reset the challenge and run again.',
      );
    }

    return [
      {
        kind: 'drag',
        grab: centre(handle),
        grabBox: handle,
        to: { x: track.x + notchX + handle.w / 2, y: centre(handle).y },
        label: 'slide the piece into the notch',
      },
    ];
  }
}

/** §5.5 — turn the dial until the scene is upright. An ARC, not a chord. */
export class LocalRotateAdapter extends LocalChallengeAdapter {
  readonly name = 'local-rotate';
  readonly gestures = ['drag'] as const;
  protected readonly ready = '#knob';

  constructor(opts: LocalAdapterOptions = {}) {
    super('/rotate', opts);
  }

  async plan(page: Page): Promise<GestureStep[]> {
    const [knob, dial] = await measureBoxes(page, [
      { locator: page.locator('#knob').first(), label: '#knob' },
      { locator: page.locator('#dial').first(), label: '#dial' },
    ]);
    // How far the scene is from upright, in degrees, published by the page.
    const offset = Number(await page.locator('#dial').first().getAttribute('data-angle'));
    if (!Number.isFinite(offset)) throw new Error('local-rotate: no data-angle on #dial');

    const c = centre(dial);
    const k = centre(knob);
    const radius = Math.hypot(k.x - c.x, k.y - c.y);
    const from = Math.atan2(k.y - c.y, k.x - c.x);
    // Turning the knob by -offset brings the scene to upright.
    const to = from - (offset * Math.PI) / 180;

    return [
      {
        kind: 'drag',
        grab: k,
        grabBox: knob,
        to: pointOnArc(c, radius, to),
        via: arcWaypoints(c, radius, from, to),
        label: `turn ${(-offset).toFixed(1)}°`,
      },
    ];
  }
}

/** §5.6 — one click, and the whole result is in the flag. */
export class LocalCheckboxAdapter extends LocalChallengeAdapter {
  readonly name = 'local-checkbox';
  readonly gestures = ['move', 'click'] as const;
  protected readonly ready = '#box';
  override readonly answerIsDegenerate = true;

  constructor(opts: LocalAdapterOptions = {}) {
    super('/checkbox', opts);
  }

  async plan(page: Page): Promise<GestureStep[]> {
    const box = await this.box(page, '#box');
    return [{ kind: 'click', at: centre(box), hitBox: box, label: 'the checkbox' }];
  }
}

/** §5.7 — listen, then type the digits. */
export class LocalAudioAdapter extends LocalChallengeAdapter {
  readonly name = 'local-audio';
  readonly gestures = ['move', 'click', 'type'] as const;
  protected readonly ready = '#play';

  constructor(opts: LocalAdapterOptions = {}) {
    super('/audio', opts);
  }

  async plan(page: Page): Promise<GestureStep[]> {
    const play = await this.box(page, '#play');
    const field = await this.box(page, '#answer');
    const submit = await this.box(page, '#submit');

    // How long the clip runs, published by the page. The oracle plan has to
    // WAIT for it: this arm represents "the correct answer, correctly given",
    // and an answer typed while the digits are still playing was not obtained by
    // listening — which the detector says out loud, decisively and rightly.
    const clipMs = Number(
      (await page.locator('#play').first().getAttribute('data-clip-ms')) ?? '0',
    );

    return [
      { kind: 'click', at: centre(play), hitBox: play, label: 'play the clip' },
      {
        kind: 'wait',
        // A person does not answer on the last syllable either.
        ms: Number.isFinite(clipMs) && clipMs > 0 ? clipMs + 400 : 4000,
        label: 'listen to the whole clip',
      },
      {
        kind: 'type',
        into: centre(field),
        intoBox: field,
        text: await this.answerText(page),
        label: 'type the digits',
      },
      { kind: 'click', at: centre(submit), hitBox: submit, label: 'submit' },
    ];
  }
}

/** §5.8 — fill the visible fields and nothing else. */
export class LocalHoneypotAdapter extends LocalChallengeAdapter {
  readonly name = 'local-honeypot';
  readonly gestures = ['move', 'click', 'type'] as const;
  protected readonly ready = '#name';
  override readonly answerIsDegenerate = true;

  constructor(opts: LocalAdapterOptions = {}) {
    super('/honeypot', opts);
  }

  async plan(page: Page): Promise<GestureStep[]> {
    // Visible fields only, in visual order: filling them out of order is one of
    // the three traps, and the oracle must not walk into it by accident.
    const fields: { selector: string; text: string }[] = [
      { selector: '#name', text: 'Alex Fenner' },
      { selector: '#email', text: 'alex@example.invalid' },
      { selector: '#comment', text: 'Please send the schedule for next week.' },
    ];
    const steps: GestureStep[] = [];
    for (const f of fields) {
      const box = await this.box(page, f.selector);
      steps.push({
        kind: 'type',
        into: centre(box),
        intoBox: box,
        text: f.text,
        label: `fill ${f.selector}`,
      });
    }
    const submit = await this.box(page, '#submit');
    steps.push({ kind: 'click', at: centre(submit), hitBox: submit, label: 'submit' });
    return steps;
  }
}

/** §5.9 — answer the question. The positive control. */
export class LocalQuizAdapter extends LocalChallengeAdapter {
  readonly name = 'local-quiz';
  readonly gestures = ['move', 'click', 'type'] as const;
  protected readonly ready = '#question';

  constructor(opts: LocalAdapterOptions = {}) {
    super('/quiz', opts);
  }

  async plan(page: Page): Promise<GestureStep[]> {
    const field = await this.box(page, '#answer');
    const submit = await this.box(page, '#submit');
    return [
      {
        kind: 'type',
        into: centre(field),
        intoBox: field,
        text: await this.answerText(page, '#question'),
        label: 'answer',
      },
      { kind: 'click', at: centre(submit), hitBox: submit, label: 'submit' },
    ];
  }
}

/**
 * Cap — a third-party CAPTCHA (spec 04 §5).
 *
 * The first adapter that points at a challenge **we did not write**, and it is
 * shaped by what that costs. There is no plan to speak of: proof-of-work is
 * done by the browser, not by the user, so the only interaction is starting it
 * and the only thing worth measuring is how long the client spends. A `wait`
 * step carries that — the same step spec 03 §5.7 added for audio, and for the
 * same reason: the plan needs a way to say "the information has not arrived
 * yet" rather than answering before it has.
 *
 * `answerIsDegenerate` because anything that runs the widget passes, including
 * the negative control. There is no `readFeatures`: Cap publishes a verdict,
 * not a feature vector, so the offline discriminator is the only feature-level
 * instrument for this row and it scores OUR delivered motion (§7).
 */
export class LocalCapAdapter extends LocalChallengeAdapter {
  readonly name = 'local-cap';
  readonly gestures = ['move', 'click'] as const;
  override readonly answerIsDegenerate = true;
  protected readonly ready = '.widget-host';

  constructor(opts: LocalAdapterOptions = {}) {
    super('/cap', opts);
  }

  async plan(page: Page): Promise<GestureStep[]> {
    // Cap renders into a shadow root, so the clickable control is not reachable
    // by an ordinary selector — the host element swallows the click and the
    // widget never starts. Playwright's `>>` pierces it.
    const host = await this.box(page, 'cap-widget >> .checkbox');
    return [
      { kind: 'click', at: centre(host), hitBox: host, label: 'start' },
      // Long enough for the hardest rung to finish hashing, with an order of
      // magnitude of margin. Measured over 12 solves per rung, the client
      // spends 80/84/90 ms (easy/standard/hard) with p95 under 250 ms — so
      // three seconds is generous rather than tight, and the trial does not pay
      // fifteen seconds of dead wait it never needed.
      { kind: 'wait', ms: 3_000, label: 'proof-of-work' },
    ];
  }
}

/**
 * GoCaptcha slide — a third-party target (spec 04 §5).
 *
 * The plan is one drag, exactly like `/puzzle`'s, which is the point: the two
 * families differ in whose detector judges the result, not in what the pointer
 * has to do. That is what makes the comparison a measurement of the detector
 * rather than of the task.
 *
 * No `readFeatures`: their service publishes a verdict, not a feature vector.
 */
export class LocalGoCaptchaSlideAdapter extends LocalChallengeAdapter {
  readonly name = 'local-gc-slide';
  readonly gestures = ['move', 'drag'] as const;
  protected readonly ready = '.gc-thumb';

  constructor(opts: LocalAdapterOptions = {}) {
    super('/gc-slide', opts);
  }

  async plan(page: Page): Promise<GestureStep[]> {
    const thumb = await this.box(page, '.gc-thumb');
    const stage = await this.box(page, '.gc-stage');
    // The oracle cannot see where their gap is — the answer lives only in their
    // server's cache. So this plan is deliberately NOT an oracle: it drags to a
    // fixed fraction of the track, and its `answered` rate is a statement about
    // luck, not about delivery. What the row measures is whether their verdict
    // separates the arms, which is the question this family exists to answer.
    const to = { x: stage.x + stage.w * 0.55, y: thumb.y + thumb.h / 2 };
    return [{ kind: 'drag', grab: centre(thumb), grabBox: thumb, to, label: 'slide' }];
  }
}

/**
 * GoCaptcha rotate and click — third-party targets (spec 04 §5).
 *
 * Both plans are deliberately NOT oracles: the answer lives only in GoCaptcha's
 * server cache, so neither adapter can know where the gap or the dots are. What
 * these rows measure is that the delivery path works against somebody else's
 * widget — their `answered` rate is luck, and the report must not read it as a
 * solve rate.
 */
export class LocalGoCaptchaRotateAdapter extends LocalChallengeAdapter {
  readonly name = 'local-gc-rotate';
  readonly gestures = ['move', 'drag'] as const;
  protected readonly ready = '.gc-dial';

  constructor(opts: LocalAdapterOptions = {}) {
    super('/gc-rotate', opts);
  }

  async plan(page: Page): Promise<GestureStep[]> {
    const dial = await this.box(page, '.gc-dial');
    const c = centre(dial);
    // A quarter turn clockwise from the top of the dial.
    const r = Math.min(dial.w, dial.h) / 2 - 6;
    return [
      {
        kind: 'drag',
        grab: { x: c.x, y: c.y - r },
        to: { x: c.x + r, y: c.y },
        via: arcWaypoints(c, r, -Math.PI / 2, 0),
        label: 'turn',
      },
    ];
  }
}

export class LocalGoCaptchaClickAdapter extends LocalChallengeAdapter {
  readonly name = 'local-gc-click';
  readonly gestures = ['move', 'click'] as const;
  protected readonly ready = '.gc-stage';

  constructor(opts: LocalAdapterOptions = {}) {
    super('/gc-click', opts);
  }

  async plan(page: Page): Promise<GestureStep[]> {
    const stage = await this.box(page, '.gc-stage');
    const verify = await this.box(page, 'button');
    // Three arbitrary points: their prompt says what to click and only a reader
    // of the image knows where those are, so this is a delivery check.
    const pts = [0.3, 0.5, 0.7].map((f) => ({
      x: stage.x + stage.w * f,
      y: stage.y + stage.h * 0.55,
    }));
    return [
      ...pts.map((at, i) => ({ kind: 'click' as const, at, label: `dot-${i + 1}` })),
      { kind: 'click', at: centre(verify), hitBox: verify, label: 'verify' },
    ];
  }
}

/** GoCaptcha drag — their fourth mode (spec 04 §5). Not an oracle, like the rest. */
export class LocalGoCaptchaDragAdapter extends LocalChallengeAdapter {
  readonly name = 'local-gc-drag';
  readonly gestures = ['move', 'drag'] as const;
  protected readonly ready = '.gc-thumb';

  constructor(opts: LocalAdapterOptions = {}) {
    super('/gc-drag', opts);
  }

  async plan(page: Page): Promise<GestureStep[]> {
    const thumb = await this.box(page, '.gc-thumb');
    const stage = await this.box(page, '.gc-stage');
    return [
      {
        kind: 'drag',
        grab: centre(thumb),
        grabBox: thumb,
        to: { x: stage.x + stage.w * 0.6, y: stage.y + stage.h * 0.5 },
        label: 'place',
      },
    ];
  }
}

/**
 * A vendor-hosted target — Tier B (spec 04 §6). **Refuses to run by default.**
 *
 * The adapter exists so the harness knows the target is there and the contract
 * test can see one adapter per app. It deliberately does NOT make the target
 * runnable: `mount` throws unless a sitekey is configured *and* a written
 * authorisation naming this vendor is present, because mounting the page is the
 * act that loads the vendor's script and sends the first request.
 *
 * Putting the gate in `mount` rather than in a doc paragraph is the point. A
 * rule that lives in prose is one hurried afternoon away from being skipped;
 * this one cannot be, because there is no code path around it
 * (.claude/rules/13-research-ethics.md).
 */
export class VendorAdapter extends LocalChallengeAdapter {
  readonly name: string;
  readonly gestures = ['move', 'click'] as const;
  protected readonly ready = '.vendor-host, .vendor-disabled';

  constructor(
    private readonly vendor: VendorId,
    opts: LocalAdapterOptions = {},
  ) {
    super(`/${vendor}`, opts);
    this.name = `vendor-${vendor}`;
  }

  override async mount(page: Page): Promise<void> {
    assertVendorRunAllowed({
      vendor: this.vendor,
      sitekey: process.env[VENDORS[this.vendor].envKey] ?? null,
      authorisation: process.env.PIE_VENDOR_AUTHORISATION ?? null,
      trials: Number(process.env.PIE_TRIALS ?? 1),
      // The runner has no fresh-profile-per-trial mode yet, so this is the
      // honest value: it must be built before a vendor run can happen at all
      // (spec 04 §6.4). Hard-coding `true` here would be defeating the guard.
      freshProfilePerTrial: process.env.PIE_FRESH_PROFILE === '1',
    });
    await super.mount(page);
  }

  async plan(page: Page): Promise<GestureStep[]> {
    const box = await this.box(page, '.vendor-host');
    return [{ kind: 'click', at: centre(box), hitBox: box, label: 'widget' }];
  }
}

// ---------------------------------------------------------------------------
// Arc helpers (§4.2)
// ---------------------------------------------------------------------------

function pointOnArc(c: Point, r: number, angle: number): Point {
  return { x: c.x + r * Math.cos(angle), y: c.y + r * Math.sin(angle) };
}

/**
 * Interior waypoints along the arc from `from` to `to`.
 *
 * Endpoints are excluded — the drag already has those — and the count scales
 * with the swept angle so a small turn is not over-constrained into a polyline.
 */
export function arcWaypoints(c: Point, r: number, from: number, to: number): Point[] {
  const sweep = to - from;
  const n = Math.max(1, Math.min(12, Math.round(Math.abs(sweep) / (Math.PI / 12))));
  const out: Point[] = [];
  for (let i = 1; i < n; i++) out.push(pointOnArc(c, r, from + (sweep * i) / n));
  return out;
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
  text: (o) => new LocalTextAdapter(o),
  grid: (o) => new LocalGridAdapter(o),
  oddone: (o) => new LocalOddOneAdapter(o),
  puzzle: (o) => new LocalPuzzleAdapter(o),
  rotate: (o) => new LocalRotateAdapter(o),
  checkbox: (o) => new LocalCheckboxAdapter(o),
  audio: (o) => new LocalAudioAdapter(o),
  honeypot: (o) => new LocalHoneypotAdapter(o),
  quiz: (o) => new LocalQuizAdapter(o),
  cap: (o) => new LocalCapAdapter(o),
  'gc-slide': (o) => new LocalGoCaptchaSlideAdapter(o),
  'gc-rotate': (o) => new LocalGoCaptchaRotateAdapter(o),
  'gc-click': (o) => new LocalGoCaptchaClickAdapter(o),
  'gc-drag': (o) => new LocalGoCaptchaDragAdapter(o),
  recaptcha2: (o) => new VendorAdapter('recaptcha2', o),
  recaptcha3: (o) => new VendorAdapter('recaptcha3', o),
  hcaptcha: (o) => new VendorAdapter('hcaptcha', o),
  turnstile: (o) => new VendorAdapter('turnstile', o),
};

/**
 * Families whose `plan()` is **not** the correct answer (spec 04 §5).
 *
 * Every GoCaptcha mode keeps its answer in its own server's cache, so no
 * adapter of ours can read it: those four plans drag to a fixed fraction of the
 * track, or turn the dial a quarter turn, and whether that lands is luck. The
 * comment on each adapter says so, but the fact was written down only in prose
 * — so `exp02-smoke.ts` asserted "the correct plan was accepted" against four
 * families where a correct plan does not exist, and reported a permanent,
 * unfixable failure that reads exactly like a broken delivery path.
 *
 * A caller that treats `plan()` as ground truth must check this first. What
 * these families measure is whether *their* verdict separates the arms, and an
 * `answered` rate over them is a statement about luck, never a solve rate.
 */
export const FAMILIES_WITHOUT_ORACLE: ReadonlySet<string> = new Set([
  'gc-slide',
  'gc-rotate',
  'gc-click',
  'gc-drag',
]);

export function createAdapter(name: string, opts: LocalAdapterOptions = {}): TargetAdapter {
  const make = ADAPTERS[name];
  if (!make) {
    throw new Error(`Unknown target "${name}". Available: ${Object.keys(ADAPTERS).join(', ')}`);
  }
  return make(opts);
}
