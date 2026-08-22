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

import { existsSync, readFileSync } from 'node:fs';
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
async function activePage(): Promise<Page> {
  if (cachedPage && !cachedPage.isClosed()) return cachedPage;
  if (!browser?.isConnected()) browser = await chromium.connectOverCDP(CDP_ENDPOINT);
  const context = browser.contexts()[0] ?? (await browser.newContext());
  const pages = context.pages();
  cachedPage = pages[pages.length - 1] ?? (await context.newPage());
  return cachedPage;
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
  const result = await deliver(await activePage(), drv, spec);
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
function registerActions(prefix: string, motion: string): void {
  server.registerTool(
    `${prefix}_click`,
    {
      description: `Click at viewport coordinate (x, y) with ${motion}. Returns delivery fidelity.`,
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
      description: `Drag from (fromX, fromY) to (toX, toY) with ${motion}. Returns delivery fidelity.`,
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
        'Returns delivery fidelity for the keystrokes.',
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
    await adapter.mount(page);
    return asJson({ ok: true, target: TARGET, url: TARGET_URL });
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
