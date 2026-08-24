#!/usr/bin/env -S npx tsx
/**
 * The PIE MCP server (spec 02 §5) — the *action* half of the seam.
 *
 * It mirrors only Playwright MCP's action tools — `pie_click`, `pie_drag`,
 * `pie_move` — but delivers each as human-like pointer motion (a fresh draw from
 * the fitted profile) instead of an instant dispatch or a linear drag. The agent
 * loads this alongside Playwright MCP and calls it to *act*; it perceives with
 * Playwright. The two read tools are ORCHESTRATOR-ONLY and are withheld from the
 * agent's toolset (§5.1) — a self-reported "solved" would inflate the rate.
 *
 * stdio transport: stdout carries the MCP protocol and NOTHING else, so every
 * diagnostic goes to stderr. The driver, runner and engine were checked to be
 * stdout-silent before this was wired.
 *
 * Launch (from ts/): `npx tsx packages/pie-mcp/src/server.ts`.
 * Config via env: PIE_CDP_ENDPOINT (default http://localhost:4709),
 * PIE_PROFILE (default the committed reference profile), PIE_SEED, PIE_CDP=0.
 */

import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { CalibratedProfile, Point, TypingProfile } from '@pie/core';
import { randomSeed, seedFrom } from '@pie/core';
import {
  type Box,
  createAdapter,
  type GestureStep,
  linearConstantVelocity,
  PIEDriver,
} from '@pie/lab';
import { DEFAULT_CDP_ENDPOINT, DEFAULT_TARGET_URL } from '@pie/lab/ports';
import { type Browser, chromium, type Page } from 'playwright';
import { z } from 'zod';
import { arcVia, deliver, readTargetState } from './delivery.js';
import { appendTrace, deliveredSoFar, traceFile } from './traces.js';

const REPO_ROOT = resolve(import.meta.dirname, '../../../..');
const CDP_ENDPOINT = process.env.PIE_CDP_ENDPOINT ?? DEFAULT_CDP_ENDPOINT;
const PROFILE_PATH =
  process.env.PIE_PROFILE ?? resolve(REPO_ROOT, 'data/profiles/ref-synthetic-0001.calibrated.json');
const TYPING_PROFILE_PATH =
  process.env.PIE_TYPING_PROFILE ??
  resolve(REPO_ROOT, 'data/profiles/ref-synthetic-typing-0001.json');
const USE_CDP = process.env.PIE_CDP !== '0';
/**
 * The viewport every agent trial runs at (`PIE_VIEWPORT=1280x1000`).
 *
 * Pinned, and pinned to the SAME size `npm run coverage` uses, for two reasons
 * that both bite hard:
 *
 * - **Layout is what the agent perceives**, so a run at another size is not the
 *   same challenge — `CellKey` already carries the viewport for exactly this
 *   reason, and agent numbers taken at one size cannot be compared with
 *   model-free numbers taken at another.
 * - **Whatever is not on screen does not exist to the agent.** At the default
 *   window (756x413 inner) `/honeypot`'s message box and Send button sit below
 *   the fold: OmniParser reported one field of four, and the agent spent 20
 *   minutes re-parsing the screen hunting for an email field it could never
 *   see, three trials in a row. That reads as a model looping; it was a window
 *   too small for the form.
 */
const VIEWPORT = (() => {
  const raw = process.env.PIE_VIEWPORT ?? '1280x1000';
  const [w, h] = raw.split(/[x,]/).map((n) => Number.parseInt(n, 10));
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 320 || h < 320) {
    throw new Error(`PIE_VIEWPORT must look like 1280x1000, got "${raw}"`);
  }
  return { width: w, height: h };
})();
const TARGET = process.env.PIE_TARGET ?? 'slider';
const TARGET_URL = process.env.PIE_TARGET_URL ?? DEFAULT_TARGET_URL;
// One seed for the whole RUN, which spans many server processes: the MCP client
// starts a fresh one per tool call, so the stream is positioned by how many
// gestures the run has already delivered rather than by an in-memory counter.
// Same run id, same draws; different gesture, different draw.
const RUN_SEED = process.env.PIE_SEED ?? randomSeed();
const TRACE_FILE = traceFile(REPO_ROOT, process.env.PIE_RUN_ID);
let gestureIndex = deliveredSoFar(TRACE_FILE);
const SEED = seedFrom(RUN_SEED, gestureIndex);

const profile = JSON.parse(readFileSync(PROFILE_PATH, 'utf8')) as CalibratedProfile;

/**
 * The keystroke profile (spec 03 §4.1). Loaded only if it is on disk: most
 * targets never type, and a missing file must fail loudly *inside the driver*,
 * naming itself, rather than becoming an invented rhythm reported as measured.
 */
const typingProfile = existsSync(TYPING_PROFILE_PATH)
  ? (JSON.parse(readFileSync(TYPING_PROFILE_PATH, 'utf8')) as TypingProfile)
  : undefined;

const driver = new PIEDriver(profile, { cdp: USE_CDP, seed: SEED, typing: typingProfile });
const adapter = createAdapter(TARGET, { baseUrl: TARGET_URL });

// The negative-control arm (spec 02 §5.2): the SAME coordinates delivered as a
// straight, constant-velocity path instead of a fresh human draw — Experiment
// 01's negative control (baselines.ts). It must be flagged; if it is not, the
// detector or the pipeline is broken.
const roboticDriver = new PIEDriver(profile, {
  cdp: USE_CDP,
  naive: true,
  seed: SEED,
  typing: typingProfile,
});
roboticDriver.makeGesture = (from: Point, to: Point, seed: string) =>
  linearConstantVelocity(from, to, seed);

let browser: Browser | null = null;
let cachedPage: Page | null = null;

/**
 * The page the agent is currently working on. Attaches to the SAME browser
 * Playwright MCP drives (over CDP on :4709) and takes the frontmost page of the
 * default context. Cached, and re-resolved if the tab was closed.
 */
/**
 * The tab the challenge is mounted in — not merely the newest one.
 *
 * "Last page wins" is only correct while the browser holds exactly one tab, and
 * this server re-resolves it in a **fresh process on every tool call**, so a tab
 * appearing mid-trial silently moves the target from under the run: `pie_type`
 * lands in one tab and `read_verdict` reads another, which answers
 * `undetermined / answered:false` because that tab never had a challenge on it.
 * That reads as "the agent failed", and it is the instrument losing the page.
 *
 * `window.__pie_target` is the bridge every challenge publishes, so it is the
 * one honest test of "is the challenge here". Searching newest-first keeps the
 * old behaviour whenever the newest tab is in fact the mounted one.
 */
async function activePage(): Promise<Page> {
  if (cachedPage && !cachedPage.isClosed()) return cachedPage;
  if (!browser?.isConnected()) browser = await chromium.connectOverCDP(CDP_ENDPOINT);
  const context = browser.contexts()[0] ?? (await browser.newContext());
  const pages = context.pages();
  for (let i = pages.length - 1; i >= 0; i--) {
    const page = pages[i];
    // Bounded: a tab mid-navigation can leave `evaluate` pending indefinitely,
    // and probing for the challenge must never be able to wedge a run.
    const mounted = await Promise.race([
      page
        .evaluate(() => Boolean((window as { __pie_target?: unknown }).__pie_target))
        .catch(() => false),
      new Promise<boolean>((r) => setTimeout(() => r(false), 2000)),
    ]);
    if (mounted) {
      cachedPage = page;
      return cachedPage;
    }
  }
  // Nothing mounted yet — the first `reset_target` of a run is exactly this
  // case, and it is what puts the challenge on the page.
  cachedPage = pages[pages.length - 1] ?? (await context.newPage());
  return cachedPage;
}

/**
 * Serialise gesture delivery across server PROCESSES.
 *
 * A model is free to emit `pie_type` and `pie_click` in the same turn, and the
 * MCP client answers by starting a **fresh server process per tool call**. Both
 * then dispatch CDP input into the same tab at once and the gestures interleave:
 * measured on `/quiz`, the submit click stole focus from the field mid-word, so
 * the keystrokes landed on the button, the field stayed empty, and the challenge
 * reported `undetermined`. It looks exactly like a model that cannot type.
 *
 * It corrupts the receipts too. The page recorder is global, so each gesture
 * also records the other's samples: the click came back with 1.99x its sample
 * count and a path efficiency of 0.46 against an intended 0.999 — a fidelity
 * failure invented entirely by the overlap.
 *
 * An in-process mutex cannot fix this, because the contending gestures are in
 * different processes. Stale locks are stolen rather than waited on forever: a
 * crashed delivery must not wedge the rest of the run.
 */
const LOCK_PATH = resolve(REPO_ROOT, 'reports/exp02/.delivery.lock');
const LOCK_STALE_MS = 60_000;
const LOCK_WAIT_MS = 120_000;

async function withDeliveryLock<T>(fn: () => Promise<T>): Promise<T> {
  mkdirSync(resolve(REPO_ROOT, 'reports/exp02'), { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  let fd: number | null = null;
  while (fd === null) {
    try {
      fd = openSync(LOCK_PATH, 'wx');
    } catch {
      try {
        if (Date.now() - statSync(LOCK_PATH).mtimeMs > LOCK_STALE_MS) unlinkSync(LOCK_PATH);
      } catch {
        // Released between our stat and our unlink; just retry.
      }
      if (Date.now() > deadline) {
        throw new Error(`PIE MCP: delivery lock held for over ${LOCK_WAIT_MS} ms (${LOCK_PATH})`);
      }
      await new Promise((r) => setTimeout(r, 30));
    }
  }
  try {
    return await fn();
  } finally {
    closeSync(fd);
    try {
      unlinkSync(LOCK_PATH);
    } catch {
      // Already stolen as stale; the next caller owns it.
    }
  }
}

const asJson = (value: unknown): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(value) }],
});

/**
 * The element a coordinate was taken from (spec 02 §5.1, optional).
 *
 * Given one, the driver draws its own point inside it rather than hitting the
 * exact coordinate every time. It is the agent's *perception* result — where the
 * element is — not a motion instruction, so it stays on the decision side of the
 * seam.
 */
const boxSchema = z
  .object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() })
  .optional()
  .describe(
    'Optional bounding box of the element being acted on, in viewport CSS pixels. ' +
      'Supply it when you know it: the pointer then lands somewhere sensible inside ' +
      'the element instead of on its exact centre.',
  );

/**
 * Deliver one gesture, record what the page saw, and answer with the fidelity.
 *
 * The trace goes to the run's JSONL (when the orchestrator set a run id) because
 * the delivered samples exist nowhere else — the offline discriminator scores
 * them later (§7.1).
 */
async function delivered(
  arm: string,
  spec: Parameters<typeof deliver>[2],
): Promise<CallToolResult> {
  const drv = arm === 'pie' ? driver : roboticDriver;
  // One gesture at a time, across PROCESSES (see withDeliveryLock).
  const result = await withDeliveryLock(async () => deliver(await activePage(), drv, spec));
  appendTrace(TRACE_FILE, {
    run_id: process.env.PIE_RUN_ID ?? '',
    arm,
    gesture_index: gestureIndex++,
    kind: spec.kind,
    profile_id: profile.metadata.profile_id,
    seed: SEED,
    run_seed: RUN_SEED,
    fidelity: result.fidelity,
    delivered: result.delivered,
  });
  return asJson(
    result.fidelity ??
      result.typingFidelity ?? {
        error: 'no delivery fidelity — the gesture produced no samples',
      },
  );
}

/** Centre of a box, used when a plan step carries one instead of a bare point. */
const centre = (b: Box) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/**
 * A plan step reduced to what the orchestrator needs to call an action tool.
 *
 * The element box travels with the coordinate so the oracle arm delivers the
 * same way the agent's does — hitting the exact centre in one arm and a drawn
 * point in the other would make the two arms differ by more than perception.
 */
function planStepJson(s: GestureStep) {
  switch (s.kind) {
    case 'drag':
      return {
        kind: 'drag',
        from: s.grabBox ? centre(s.grabBox) : s.grab,
        to: s.to,
        grabBox: s.grabBox,
      };
    case 'click':
      return { kind: 'click', at: s.hitBox ? centre(s.hitBox) : s.at, hitBox: s.hitBox };
    case 'move':
      return { kind: 'move', to: s.toBox ? centre(s.toBox) : s.to, toBox: s.toBox };
    case 'type':
      // The oracle plan carries the answer text; the orchestrator dictates it to
      // a `*_type` tool. The agent arm never sees this — it reads the challenge.
      return {
        kind: 'type',
        into: s.intoBox ? centre(s.intoBox) : s.into,
        intoBox: s.intoBox,
        text: s.text,
      };
    case 'wait':
      // Pacing, not a gesture. The orchestrator sleeps; there is no tool for it,
      // and there should not be — an agent decides when to act by perceiving.
      return { kind: 'wait', ms: s.ms };
  }
}

const server = new McpServer({ name: 'pie-mcp', version: '0.1.0' });

/**
 * Register the three action tools (`<prefix>_click/drag/move`) for one delivery
 * arm. `pie` delivers human-like motion; `robotic` delivers a straight line —
 * the negative control. Same coordinate interface either way, so an arm is
 * chosen by which tools the agent is handed (spec 02 §5.3), not by a flag.
 */
/**
 * Appended to every action tool's description.
 *
 * The delivery lock stops two gestures from interleaving, but it cannot fix
 * their ORDER: tool calls issued in one turn are dispatched concurrently, so a
 * serialised pair can still run submit-then-type. On `/quiz` that submits an
 * empty field and the challenge answers `undetermined`, which is indistinguishable
 * from the model getting the question wrong. Sequencing is the caller's, so it
 * has to be said where the caller reads.
 */
const ONE_AT_A_TIME =
  ' IMPORTANT: call this tool ALONE, never alongside another action tool in the same turn. ' +
  'Wait for its result before the next action. Gestures issued together are delivered in an ' +
  'unpredictable order — typing then submitting must be two separate turns, in that order.';

function registerActions(prefix: string, motion: string): void {
  server.registerTool(
    `${prefix}_click`,
    {
      description:
        `Click at viewport coordinate (x, y) with ${motion}. Returns delivery fidelity.` +
        ONE_AT_A_TIME,
      inputSchema: {
        x: z.number().describe('viewport x, CSS pixels'),
        y: z.number().describe('viewport y, CSS pixels'),
        hitBox: boxSchema,
      },
    },
    async ({ x, y, hitBox }) => delivered(prefix, { kind: 'click', at: { x, y }, hitBox }),
  );

  server.registerTool(
    `${prefix}_drag`,
    {
      description:
        `Drag from (fromX, fromY) to (toX, toY) with ${motion}. Returns delivery fidelity.` +
        ONE_AT_A_TIME,
      inputSchema: {
        fromX: z.number(),
        fromY: z.number(),
        toX: z.number(),
        toY: z.number(),
        grabBox: boxSchema,
      },
    },
    async ({ fromX, fromY, toX, toY, grabBox }) =>
      delivered(prefix, {
        kind: 'drag',
        from: { x: fromX, y: fromY },
        to: { x: toX, y: toY },
        grabBox,
      }),
  );

  server.registerTool(
    `${prefix}_move`,
    {
      description: `Move the pointer to (x, y) with ${motion}, without clicking. Returns delivery fidelity.`,
      inputSchema: { x: z.number(), y: z.number(), toBox: boxSchema },
    },
    async ({ x, y, toBox }) => delivered(prefix, { kind: 'move', to: { x, y }, toBox }),
  );

  /**
   * Typing (spec 03 §4.1). Takes a STRING, never a key sequence with timings:
   * the agent decides what to type, PIE decides the dwell and flight.
   *
   * The robotic arm gets the same tool with an instant, fixed-interval delivery,
   * so the negative control for a text challenge is the same code path with a
   * different rhythm — not a separate tool that could drift from it.
   */
  server.registerTool(
    `${prefix}_type`,
    {
      description:
        `Click the field at (x, y) and type TEXT with ${motion === 'a straight, constant-velocity path (the negative control)' ? 'a fixed interval and no corrections (the negative control)' : 'human keystroke timing drawn from the fitted typing profile'}. ` +
        'Pass the text you want in the field; per-key timing is not yours to set. ' +
        'Returns delivery fidelity for the keystrokes.' +
        ONE_AT_A_TIME,
      inputSchema: {
        x: z.number().describe('viewport x of the field, CSS pixels'),
        y: z.number().describe('viewport y of the field, CSS pixels'),
        text: z.string().describe('the text to type'),
        intoBox: boxSchema,
      },
    },
    async ({ x, y, text, intoBox }) =>
      delivered(prefix, { kind: 'type', into: { x, y }, text, intoBox }),
  );

  /**
   * Rotation (spec 03 §4.2). The agent says where the dial is and what angle it
   * wants; the arc is derived here.
   *
   * It deliberately does not accept waypoints. A hand on a knob follows the
   * ring, and an agent that could supply the path would be emitting motion
   * rather than a decision — the one thing the seam exists to prevent.
   */
  server.registerTool(
    `${prefix}_rotate`,
    {
      description:
        `Turn a dial by dragging its knob along the arc, with ${motion}. Give the dial's ` +
        'centre and radius and the knob angles (radians, measured from the centre, ' +
        'x-axis = 0). The path along the ring is computed here.',
      inputSchema: {
        centreX: z.number(),
        centreY: z.number(),
        radius: z.number().describe('distance from the dial centre to the knob, CSS pixels'),
        fromAngle: z.number().describe('the knob’s current angle, radians'),
        toAngle: z.number().describe('the angle to turn it to, radians'),
      },
    },
    async ({ centreX, centreY, radius, fromAngle, toAngle }) => {
      const centre = { x: centreX, y: centreY };
      const at = (a: number) => ({
        x: centre.x + radius * Math.cos(a),
        y: centre.y + radius * Math.sin(a),
      });
      return delivered(prefix, {
        kind: 'drag',
        from: at(fromAngle),
        to: at(toAngle),
        // The robotic arm ignores these and cuts the chord, which is exactly
        // what makes it the control for this family.
        via: arcVia(centre, radius, fromAngle, toAngle),
      });
    },
  );
}

registerActions('pie', 'human-like pointer motion (a fresh draw from the fitted profile)');
registerActions('robotic', 'a straight, constant-velocity path (the negative control)');

server.registerTool(
  'read_verdict',
  {
    description:
      "ORCHESTRATOR ONLY (withhold from the agent, spec 02 §5.1). Read the target's detector verdict, score and features from window.__pie_target.",
    inputSchema: {},
  },
  async () => asJson(await readTargetState(await activePage())),
);

server.registerTool(
  'read_score',
  {
    description:
      "ORCHESTRATOR ONLY. Read just the detector's raw score, if the target exposes one.",
    inputSchema: {},
  },
  async () => asJson({ score: (await readTargetState(await activePage()))?.score ?? null }),
);

server.registerTool(
  'reset_target',
  {
    description:
      'ORCHESTRATOR ONLY. Navigate the browser to the challenge and wait for it to be interactive — a fresh trial. Returns the target name and URL.',
    inputSchema: {},
  },
  async () => {
    const page = await activePage();
    // Before mounting, never after: resizing a mounted challenge would relayout
    // it under the agent mid-trial.
    //
    // Applied then VERIFIED, because a page that is still navigating accepts the
    // call and keeps its old metrics — which is how the first trial of a run came
    // to be recorded at 1280x957 while every later one ran at 1280x1000. Two
    // sizes in one run is two challenges, so it is worth a retry.
    for (let attempt = 0; attempt < 3; attempt++) {
      await page.setViewportSize(VIEWPORT).catch(() => {});
      const got = await page
        .evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
        .catch(() => null);
      if (got && got.width === VIEWPORT.width && got.height === VIEWPORT.height) break;
      await page.waitForTimeout(150);
    }
    await adapter.mount(page);
    return asJson({ ok: true, target: TARGET, url: TARGET_URL, viewport: VIEWPORT });
  },
);

server.registerTool(
  'read_provenance',
  {
    description:
      'ORCHESTRATOR ONLY. What this server would put in a run record (spec 02 §7.3): the ' +
      'delivery profile and its provenance, the root seed, the target and its URL, and the ' +
      'detector version the target page publishes. Read once per run, not per trial.',
    inputSchema: {},
  },
  async () => {
    const page = await activePage();
    const detector = await page
      .evaluate(() => window.__pie_target?.version ?? null)
      .catch(() => null);
    // The window size decides the layout, and the layout is what the agent
    // perceives — two runs at different sizes are not the same challenge.
    const viewport = await page
      .evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
      .catch(() => null);
    return asJson({
      target: TARGET,
      target_url: TARGET_URL,
      adapter: adapter.name,
      detector_version: detector,
      viewport,
      profile_id: profile.metadata.profile_id,
      profile_source: profile.metadata.source,
      profile_gesture: profile.metadata.gesture,
      seed: RUN_SEED,
      gestures_delivered: gestureIndex,
      cdp_dispatch: USE_CDP,
      cdp_endpoint: CDP_ENDPOINT,
      trace_file: TRACE_FILE,
    });
  },
);

server.registerTool(
  'oracle_plan',
  {
    description:
      'ORCHESTRATOR ONLY — the positive control (spec 02 §6.1). Return the CORRECT plan for the current challenge, as resolved coordinates, i.e. "perfect perception". Used to measure the ceiling and to drive the oracle arm; never handed to the agent, whose job is to derive the plan itself.',
    inputSchema: {},
  },
  async () => {
    const plan = await adapter.plan(await activePage());
    return asJson({ target: TARGET, steps: plan.map(planStepJson) });
  },
);

await server.connect(new StdioServerTransport());
console.error(
  `[pie-mcp] ready — CDP ${CDP_ENDPOINT}, profile ${profile.metadata.profile_id} (${profile.metadata.source})`,
);
