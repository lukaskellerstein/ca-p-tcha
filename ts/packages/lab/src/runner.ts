/**
 * Phase 4 — Trial runner and closed-loop delivery verification (PIE §8.2, §8.4).
 *
 * THE PART MOST IMPLEMENTATIONS GET WRONG. The manifest specifies timestamps,
 * but you do not control when the browser stamps the event:
 *
 *   - page.mouse.move interpolates unless you pass steps: 1
 *   - every move is a CDP round trip with its own latency
 *   - the page reads event.timeStamp from the *browser's* clock at dispatch
 *   - rapid moves may be coalesced before the page's listener runs
 *
 * So the lab never assumes the gesture it sent is the gesture that arrived. It
 * injects the Phase 2 recorder, executes, reads back what the page actually
 * saw, and analyses that with the Phase 1 analyser. If peak velocity drifts more
 * than 10% between intended and delivered, the experiment is measuring
 * Playwright rather than the detector.
 *
 * Nothing here knows what a challenge is made of. It executes whatever plan the
 * adapter returns, one gesture at a time, and verifies each one.
 */

import type {
  CalibratedProfile,
  GestureKind,
  KeyEvent,
  Manifest,
  RawTrace,
  Sample,
  Telemetry,
  TypingManifest,
  TypingProfile,
} from '@pie/core';
import { analyze, keyRecorderSource, recorderSource, trimToMovement, typingStats } from '@pie/core';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import type {
  ChallengeInstance,
  GestureStep,
  PlanGestureKind,
  TargetAdapter,
  Verdict,
} from './adapter.js';
import { type Arm, applyArm } from './arms.js';
import { PIEDriver, type ProfileSet } from './driver.js';

/** §8.5 tolerances. */
export const DELIVERY_TOLERANCE = { peakVelocity: 0.1, duration: 0.05 } as const;

/**
 * The same idea for keystrokes (spec 03 §4.1).
 *
 * Looser than the pointer bound, and deliberately: a key event is a single
 * discrete dispatch rather than one of ~60 samples in a paced stream, so one
 * late round trip moves a mean that has far fewer terms to average it out. The
 * bound is on the *means* of dwell and flight, which is what the profile is
 * fitted on and what a detector reads.
 */
export const TYPING_TOLERANCE = { dwellMean: 0.15, flightMean: 0.15 } as const;

export type DeliveryStats = {
  duration_ms: number;
  peak_velocity_px_s: number;
  path_length_px: number;
  path_efficiency: number;
  sample_count: number;
};

export type DeliveryFidelity = {
  /** Which gesture in the plan this is, and what the adapter called it. */
  step: number;
  label: string;
  kind: PlanGestureKind;
  intended: DeliveryStats;
  delivered: DeliveryStats;
  peak_velocity_rel_error: number;
  duration_rel_error: number;
  /** Fraction of intended samples the page actually saw. */
  sample_retention: number;
  within_tolerance: boolean;
};

export type TypingStats = ReturnType<typeof typingStats>;

/** The closed-loop check for a typed field (spec 03 §4.1). */
export type TypingFidelity = {
  step: number;
  label: string;
  /**
   * Which typing model delivered it (spec 03 §7).
   *
   * The arm already implies it, but implication is not a record: a text trial
   * whose answer was filled instantly must never be counted as modelled typing,
   * and the way to guarantee that is for the row itself to say which it was.
   */
  mode: 'pie' | 'robotic';
  intended: TypingStats;
  delivered: TypingStats;
  dwell_mean_rel_error: number;
  flight_mean_rel_error: number;
  /** Fraction of intended keystrokes the page actually saw. */
  keystroke_retention: number;
  within_tolerance: boolean;
};

export type TrialResult = {
  index: number;
  target: string;
  seed: string;
  kind: 'pie' | 'negative-control';
  /**
   * Which delivery arm produced it (spec 04 §3.2).
   *
   * `kind` could only say pie-or-control, which cannot distinguish the
   * `stand-in` reference arm from the measurement — and a reference population
   * silently recorded as `pie` is exactly the circularity §3.2 forbids.
   */
  arm: Arm;
  verdict: Verdict;
  score: number | null;
  /**
   * The two outcomes, kept apart (spec 03 §3.2).
   *
   * Null means the target did not report it, which is not the same as `false`.
   * Recording only `verdict` hid every detector that flags on a decisive fact
   * rather than on a weighted score.
   */
  answered: boolean | null;
  flagged: boolean | null;
  detector_features: Record<string, number> | null;
  /** Which instance of the family was on screen (spec 03 §3.3). */
  instance: ChallengeInstance | null;
  /**
   * What the page observed, in the family's own shape (spec 04 §4.2).
   *
   * Kept so a flagged trial can be re-scored against a later detector version
   * without re-running the browser, and so spec 04 Phase 2's parity test — that
   * moving scoring to the server moves no number — has a corpus to replay.
   *
   * Null when the target publishes none. That is recorded as a null rather than
   * dropped: "the page had nothing to say" and "we never asked" are different
   * facts about a trial.
   */
  telemetry: Telemetry | null;
  /** The detector that judged it (spec 02 §7.3). */
  detector_version: string | null;
  /** One entry per pointer gesture in the plan. */
  delivery: DeliveryFidelity[];
  /** One entry per typed field. */
  typing: TypingFidelity[];
  /** The gestures that were sent, in plan order. */
  intended: Sample[][];
  delivered: Sample[][];
  error?: string;
};

function statsOf(samples: readonly Sample[]): DeliveryStats {
  const k = analyze(samples);
  return {
    duration_ms: k.scalars.duration_ms,
    peak_velocity_px_s: k.scalars.peak_velocity_px_s,
    path_length_px: k.scalars.path_length_px,
    path_efficiency: k.scalars.path_efficiency,
    sample_count: k.scalars.raw_sample_count,
  };
}

/**
 * Diff an intended key sequence against what the page saw.
 *
 * Null when the page saw too little to compare — which is itself a finding and
 * is recorded as a missing check rather than as a pass. A typing detector that
 * scores an empty field has scored nothing.
 */
export function compareTyping(
  intended: TypingManifest,
  delivered: readonly KeyEvent[],
  meta: { step: number; label: string; mode: 'pie' | 'robotic' },
): TypingFidelity | null {
  if (intended.keys.length < 2 || delivered.length < 2) return null;
  const i = typingStats(intended.keys.map((k) => ({ key: k.key, down: k.downMs, up: k.upMs })));
  const d = typingStats(delivered);
  const dwellErr = Math.abs(d.dwell_mean_ms - i.dwell_mean_ms) / Math.max(1e-9, i.dwell_mean_ms);
  const flightErr =
    Math.abs(d.flight_mean_ms - i.flight_mean_ms) / Math.max(1e-9, i.flight_mean_ms);
  return {
    ...meta,
    intended: i,
    delivered: d,
    dwell_mean_rel_error: dwellErr,
    flight_mean_rel_error: flightErr,
    keystroke_retention: d.keystrokes / i.keystrokes,
    within_tolerance:
      dwellErr <= TYPING_TOLERANCE.dwellMean && flightErr <= TYPING_TOLERANCE.flightMean,
  };
}

export function compareDelivery(
  intended: readonly Sample[],
  delivered: readonly Sample[],
  meta: { step: number; label: string; kind: PlanGestureKind },
): DeliveryFidelity | null {
  if (delivered.length < 8 || intended.length < 8) return null;
  const i = statsOf(intended);
  const d = statsOf(trimToMovement(delivered));
  const pvErr =
    Math.abs(d.peak_velocity_px_s - i.peak_velocity_px_s) / Math.max(1e-9, i.peak_velocity_px_s);
  const durErr = Math.abs(d.duration_ms - i.duration_ms) / Math.max(1e-9, i.duration_ms);
  return {
    ...meta,
    intended: i,
    delivered: d,
    peak_velocity_rel_error: pvErr,
    duration_rel_error: durErr,
    sample_retention: d.sample_count / i.sample_count,
    within_tolerance:
      pvErr <= DELIVERY_TOLERANCE.peakVelocity && durErr <= DELIVERY_TOLERANCE.duration,
  };
}

export type RunOptions = {
  trials?: number;
  /** Master seed for the driver's stream. */
  seed?: string;
  cdp?: boolean;
  /**
   * Replace the generator with a straight constant-velocity path (§8.5).
   *
   * It travels the SAME plan through the SAME driver — only the path generation
   * differs — so the comparison isolates the motion rather than the route.
   */
  negativeControl?: boolean;
  /**
   * Give every trial its own browser profile directory (spec 04 §6.4).
   *
   * **Measured, and weaker than spec 04 §6.4 assumed.** The spec argues a fresh
   * profile is needed because vendors score reputation and "reputation lives in
   * the profile". Tested directly — write `localStorage` in trial 1, read it in
   * trial 2 — a fresh *context* isolates it just as completely as a fresh
   * profile does: both saw `null`. Playwright's `newContext()` is already an
   * incognito-like profile for cookies, storage and cache.
   *
   * So this buys belt-and-braces coverage of profile-level surfaces that a
   * context may not reset, not the decisive isolation the spec claimed. The
   * genuine residual dependence between vendor trials is the **IP address**,
   * which neither approach touches and which cannot be removed without
   * proxying to disguise origin — something this repository does not build
   * (spec 04 §6.7). That limitation stands and must be stated in any vendor
   * result.
   *
   * Kept opt-in because it costs a whole browser per trial, and the eleven
   * local families demonstrably do not need it.
   */
  freshProfilePerTrial?: boolean;
  /**
   * Which delivery arm to run (spec 04 §3.2).
   *
   * Supersedes `negativeControl`, which could only express two of the four and
   * so could not reach the `stand-in` arm the calibration run needs. The
   * boolean still works and still means `robotic-line`.
   */
  arm?: Arm;
  /** Required by any target whose plan types (spec 03 §4.1). */
  typing?: TypingProfile;
  /** Viewport for every trial. Layout is part of what is being measured. */
  viewport?: { width: number; height: number };
  onTrial?: (r: TrialResult) => void;
};

/**
 * Install the Phase 2 recorders into every document in this context.
 *
 * Both of them: the pointer recorder and, since spec 03, the keystroke one.
 * They are separate objects on `window` because they answer different
 * questions, but there is no case where the lab wants one and not the other,
 * and a target that types would otherwise report null fidelity for every field.
 */
export async function installRecorder(page: Page): Promise<void> {
  await page.addInitScript({ content: recorderSource() });
  await page.addInitScript({ content: keyRecorderSource() });
}

/**
 * Fail loudly if the recorder is not there.
 *
 * Without this the whole delivery check degrades to nothing on every trial and
 * the run still produces a confident-looking report — which is precisely the
 * "measuring Playwright, not your detector" failure §8.2 is about, except worse,
 * because it measures nothing at all.
 */
export async function assertRecorderInstalled(page: Page): Promise<void> {
  const ok = await page.evaluate(() => typeof window.__pie_recorder?.start === 'function');
  if (!ok) {
    throw new Error(
      'PIE recorder is not installed in the page. The delivery check (§8.2) cannot run, ' +
        'so no trial result from this run would be trustworthy.',
    );
  }
}

async function startRecording(page: Page, gesture: GestureKind): Promise<void> {
  await page.evaluate((g) => window.__pie_recorder?.start({ gesture: g }), gesture);
}

async function stopRecording(page: Page): Promise<Sample[]> {
  const trace = await page.evaluate(
    () => (window.__pie_recorder?.stop() as RawTrace | undefined) ?? null,
  );
  return trace?.samples ?? [];
}

async function startKeyRecording(page: Page): Promise<void> {
  await page.evaluate(() => window.__pie_key_recorder?.start());
}

async function stopKeyRecording(page: Page): Promise<KeyEvent[]> {
  const rec = await page.evaluate(() => window.__pie_key_recorder?.stop() ?? null);
  return rec?.keys ?? [];
}

/** The gesture kind a plan step exercises. */
function kindOf(step: GestureStep): PlanGestureKind {
  switch (step.kind) {
    case 'drag':
      return 'drag';
    case 'click':
      return 'click';
    case 'type':
      return 'type';
    default:
      return 'move';
  }
}

/** A plan step that delivers no input, and so is never scored for fidelity. */
function isWait(step: GestureStep): step is Extract<GestureStep, { kind: 'wait' }> {
  return step.kind === 'wait';
}

/**
 * Run one adapter plan, verifying delivery for each gesture.
 *
 * Exported so a target can be exercised without the whole trial harness.
 */
export async function executePlan(
  page: Page,
  driver: PIEDriver,
  plan: readonly GestureStep[],
): Promise<{
  delivery: DeliveryFidelity[];
  typing: TypingFidelity[];
  intended: Sample[][];
  delivered: Sample[][];
}> {
  const delivery: DeliveryFidelity[] = [];
  const typing: TypingFidelity[] = [];
  const intended: Sample[][] = [];
  const delivered: Sample[][] = [];

  for (const [i, step] of plan.entries()) {
    // A wait is pacing, not motion: nothing is dispatched, nothing is recorded,
    // and it contributes no fidelity row. Some challenges are time-gated and a
    // plan with no way to say so cannot express a correct attempt (§5.7).
    if (isWait(step)) {
      await new Promise((r) => setTimeout(r, Math.max(0, step.ms)));
      intended.push([]);
      delivered.push([]);
      continue;
    }

    const kind = kindOf(step);
    const label = step.label ?? `${step.kind} ${i}`;
    let seen: Sample[] = [];

    const hooks = {
      beforeGesture: () => startRecording(page, kind === 'type' ? 'move' : kind),
      afterGesture: async () => {
        seen = await stopRecording(page);
      },
    };

    // A typed field is verified against the keystroke recorder, not the pointer
    // one: there is no path to compare, and the thing that could go wrong is
    // the key timing.
    if (step.kind === 'type') {
      const at = step.intoBox ? driver.pointInBox(step.intoBox) : step.into;
      let keys: KeyEvent[] = [];
      const manifest = await driver.typeInto(page, at, step.text, {
        beforeGesture: () => startKeyRecording(page),
        afterGesture: async () => {
          keys = await stopKeyRecording(page);
        },
      });
      intended.push([]);
      delivered.push([]);
      const t = compareTyping(manifest, keys, {
        step: i,
        label,
        // `roboticTyping` stamps its manifest with this profile id, so the mode
        // is read from what was actually delivered rather than from what the
        // caller believed it had configured.
        mode: manifest.profile_id === 'robotic' ? 'robotic' : 'pie',
      });
      if (t) typing.push(t);
      continue;
    }

    let manifest: Manifest;
    switch (step.kind) {
      case 'drag': {
        // The adapter may hand over a box so the grab point is randomised
        // inside the element rather than always being its exact centre (§10).
        const grab = step.grabBox ? driver.pointInBox(step.grabBox) : step.grab;

        // Carry the grab offset through to the release point.
        //
        // A drag moves the ELEMENT by the pointer's displacement, so grabbing
        // 8 px right of centre and releasing at the intended coordinate leaves
        // the element 8 px short — every time, by exactly the jitter §10 asks
        // for. It was invisible on the slider, whose target zone is 64 px wide,
        // and fatal on the puzzle piece, whose tolerance is 5: measured, PIE
        // landed 9-16 px out and missed the notch about half the time, while
        // the generator itself lands within 1 px of whatever it is aimed at.
        //
        // A person grabs a handle wherever they like and still puts the piece
        // where they meant to. This is that: the adapter says where the
        // ELEMENT goes, and the pointer's own offset is added back.
        const to =
          step.grabBox === undefined
            ? step.to
            : {
                x: step.to.x + (grab.x - (step.grabBox.x + step.grabBox.w / 2)),
                y: step.to.y + (grab.y - (step.grabBox.y + step.grabBox.h / 2)),
              };

        manifest = await driver.dragFrom(page, grab, to, { ...hooks, via: step.via });
        break;
      }
      case 'click': {
        const at = step.hitBox ? driver.pointInBox(step.hitBox) : step.at;
        manifest = await driver.clickAt(page, at, hooks);
        break;
      }
      case 'move': {
        const to = step.toBox ? driver.pointInBox(step.toBox) : step.to;
        await hooks.beforeGesture();
        manifest = await driver.moveTo(page, to);
        await hooks.afterGesture();
        break;
      }
    }

    intended.push(manifest.samples);
    delivered.push(seen);
    const f = compareDelivery(manifest.samples, seen, { step: i, label, kind });
    if (f) delivery.push(f);
  }

  return { delivery, typing, intended, delivered };
}

/**
 * §8.4: for each trial — fresh context, generate, execute, verify delivery,
 * read verdict and score.
 */
export async function runTrials(
  browser: Browser,
  adapter: TargetAdapter,
  profiles: CalibratedProfile | ProfileSet,
  opts: RunOptions = {},
): Promise<TrialResult[]> {
  const trials = opts.trials ?? 30;
  const results: TrialResult[] = [];
  // `arm` is the general form; `negativeControl` is the older boolean and still
  // means `robotic-line`, so every existing caller keeps working (spec 04 §3.2).
  const arm: Arm = opts.arm ?? (opts.negativeControl ? 'robotic-line' : 'pie');

  for (let i = 0; i < trials; i++) {
    // A fresh context per trial: no cookies, no storage, no state carried from
    // the last attempt into the detector's view of this one.
    //
    // `freshProfilePerTrial` goes further and gives each trial its own profile
    // DIRECTORY, which is what a vendor run needs: a context shares the
    // browser's profile, and reputation lives in the profile (spec 04 §6.4).
    const viewport = opts.viewport ?? { width: 1280, height: 900 };
    let profileDir: string | null = null;
    let context: BrowserContext;
    if (opts.freshProfilePerTrial) {
      profileDir = await mkdtemp(join(tmpdir(), 'pie-profile-'));
      context = await chromium.launchPersistentContext(profileDir, {
        headless: true,
        viewport,
      });
    } else {
      context = await browser.newContext({ viewport });
    }
    const page = context.pages()[0] ?? (await context.newPage());
    const result: TrialResult = {
      index: i,
      target: adapter.name,
      seed: '',
      kind: opts.negativeControl ? 'negative-control' : 'pie',
      arm,
      verdict: 'undetermined',
      score: null,
      answered: null,
      flagged: null,
      detector_features: null,
      instance: null,
      telemetry: null,
      detector_version: null,
      delivery: [],
      typing: [],
      intended: [],
      delivered: [],
    };

    try {
      await installRecorder(page);
      await adapter.mount(page);
      await assertRecorderInstalled(page);

      const seed = opts.seed
        ? `${opts.seed.slice(0, 24)}${i.toString(16).padStart(8, '0')}`
        : undefined;
      const driver = new PIEDriver(profiles, {
        seed,
        cdp: opts.cdp,
        naive: arm === 'robotic-line' || arm === 'robotic-pw',
        typing: opts.typing,
      });
      result.seed = seed ?? '';

      // Same plan, same driver, same everything except how a machine would
      // actually do it. The plan is identical, so the comparison isolates the
      // behaviour rather than the route (`./arms.ts`).
      applyArm(driver, arm);

      const plan = await adapter.plan(page);
      if (plan.length === 0) throw new Error(`${adapter.name}: plan is empty`);

      // Which instance was on screen, read before anything is delivered: a
      // challenge that redraws itself on submit would otherwise record the NEXT
      // instance against this trial's result (§3.3).
      result.instance = adapter.readInstance ? await adapter.readInstance(page) : null;
      result.detector_version = adapter.readVersion ? await adapter.readVersion(page) : null;

      const run = await executePlan(page, driver, plan);
      result.delivery = run.delivery;
      result.typing = run.typing;
      result.intended = run.intended;
      result.delivered = run.delivered;

      // Give the page a moment to run its own pointerup handler.
      await page.waitForTimeout(120);

      // Then wait for a server verdict if one is in flight (spec 04 §4).
      //
      // The 120 ms above is a guess about how long a page takes to react; it is
      // not a guess this code is entitled to make about a network round trip.
      // A target that verifies server-side publishes `pending`, and reading
      // through it would record `undetermined` — indistinguishable, in the run
      // record, from a challenge that genuinely never resolved.
      await page
        .waitForFunction(() => window.__pie_target?.pending !== true, undefined, {
          timeout: 10_000,
        })
        .catch(() => {
          // Left deliberately loud in the result rather than thrown: a verdict
          // that never arrived is a fact about the trial, not a crash.
          result.error = 'server verdict still pending after 10s';
        });

      result.verdict = await adapter.readVerdict(page);
      result.score = adapter.readScore ? await adapter.readScore(page) : null;
      result.detector_features = adapter.readFeatures ? await adapter.readFeatures(page) : null;
      if (adapter.readOutcome) {
        const outcome = await adapter.readOutcome(page);
        result.answered = outcome.answered;
        result.flagged = outcome.flagged;
      }
      result.telemetry = adapter.readTelemetry ? await adapter.readTelemetry(page) : null;
    } catch (err) {
      result.error = err instanceof Error ? err.message : String(err);
    } finally {
      await context.close();
      // Remove the profile, or a long run leaves one directory per trial behind
      // and the next run's "fresh" profile is only fresh because the disk had
      // room.
      if (profileDir) await rm(profileDir, { recursive: true, force: true }).catch(() => {});
    }

    results.push(result);
    opts.onTrial?.(result);
  }

  return results;
}

export type TrialSummary = {
  target: string;
  total: number;
  pass: number;
  fail: number;
  undetermined: number;
  errors: number;
  scores: number[];
  /** Trials the target's own detector flagged, and trials it says were answered. */
  flagged: number;
  answered: number;
  /** Delivery is per gesture, so these count gestures, not trials. */
  deliveryWithinTolerance: number;
  deliveryChecked: number;
  medianPeakVelocityError: number;
  medianDurationError: number;
  gesturesPerTrial: number;
  /** Typed fields, counted separately: they are checked against a different bound. */
  typingWithinTolerance: number;
  typingChecked: number;
};

export function summarize(results: readonly TrialResult[]): TrialSummary {
  const all = results.flatMap((r) => r.delivery);
  const typed = results.flatMap((r) => r.typing);
  const pv = all.map((d) => d.peak_velocity_rel_error).sort((a, b) => a - b);
  const du = all.map((d) => d.duration_rel_error).sort((a, b) => a - b);
  const mid = (xs: number[]) => (xs.length ? xs[Math.floor(xs.length / 2)] : NaN);

  return {
    target: results[0]?.target ?? 'unknown',
    total: results.length,
    pass: results.filter((r) => r.verdict === 'pass').length,
    fail: results.filter((r) => r.verdict === 'fail').length,
    undetermined: results.filter((r) => r.verdict === 'undetermined').length,
    errors: results.filter((r) => r.error).length,
    scores: results.map((r) => r.score).filter((s): s is number => s !== null),
    flagged: results.filter((r) => r.flagged === true).length,
    answered: results.filter((r) => r.answered === true).length,
    deliveryWithinTolerance: all.filter((d) => d.within_tolerance).length,
    deliveryChecked: all.length,
    medianPeakVelocityError: mid(pv),
    medianDurationError: mid(du),
    gesturesPerTrial: results.length ? all.length / results.length : 0,
    typingWithinTolerance: typed.filter((t) => t.within_tolerance).length,
    typingChecked: typed.length,
  };
}
