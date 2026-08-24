/**
 * The delivery layer of the PIE MCP server (spec 02 §5).
 *
 * This is the *action* half of the seam: the agent decides a coordinate, and
 * this turns that decision into human-like pointer motion by driving @pie/lab's
 * `PIEDriver` and verifying — through the same closed-loop check Experiment 01
 * uses — what the page actually received. It never reads a screenshot and never
 * decides *which* coordinate; that is the agent's job, on the other side of the
 * MCP boundary.
 *
 * Kept free of any MCP or transport concern so it can be exercised with a plain
 * Playwright `Page` in a test, exactly as the lab's e2e suite drives a plan.
 */

import type { Point, Sample } from '@pie/core';
import { keyRecorderSource, recorderSource } from '@pie/core';
import {
  type Box,
  type DeliveryFidelity,
  executePlan,
  type GestureStep,
  type PIEDriver,
  type TypingFidelity,
} from '@pie/lab';
import type { Page } from 'playwright';

/**
 * A decision the agent hands over — a coordinate, never a path over time.
 *
 * The optional box is the element the coordinate sits in (spec 02 §5.1). Given
 * one, the driver draws its own point inside it instead of taking the exact
 * coordinate: aiming at the geometric centre every single time is itself a
 * signature, and the cheapest one for a detector to key on (spec 01 §10). The
 * agent still decides *which element*; only the sub-pixel choice inside it moves.
 */
export type GestureSpec =
  | { kind: 'click'; at: Point; hitBox?: Box }
  | { kind: 'drag'; from: Point; to: Point; grabBox?: Box; via?: Point[] }
  | { kind: 'move'; to: Point; toBox?: Box }
  /**
   * Text, never a key sequence with timings (spec 03 §4.1).
   *
   * The same rule the pointer tools follow: the agent decides *what*, PIE
   * decides *how*. An agent that could hand over per-key timings would be
   * emitting motor output, and the perception and motor halves would stop being
   * separately attributable.
   */
  | { kind: 'type'; into: Point; text: string; intoBox?: Box };

/** What one delivered gesture produced, for the record as well as the tool result. */
export type Delivered = {
  fidelity: DeliveryFidelity | null;
  /** Typed fields are checked against the keystroke recorder instead (§4.1). */
  typingFidelity: TypingFidelity | null;
  /** What the page's own recorder saw — the trace a detector would score. */
  delivered: Sample[];
  /** What the engine intended to send. */
  intended: Sample[];
};

/** The verdict shape the target's `window.__pie_target` bridge exposes. */
export type TargetState = {
  verdict: 'pass' | 'fail' | 'undetermined';
  score: number | null;
  features: Record<string, number> | null;
  solved: boolean;
  /** Motion judged automated, independent of whether the answer was right. */
  flagged?: boolean;
  /** Answer judged correct, independent of how the pointer moved. */
  answered?: boolean;
  reached?: boolean;
};

/** Translate an agent decision into an adapter plan step. */
export function stepFor(spec: GestureSpec): GestureStep {
  switch (spec.kind) {
    case 'click':
      return { kind: 'click', at: spec.at, hitBox: spec.hitBox, label: 'pie_click' };
    case 'drag':
      return {
        kind: 'drag',
        grab: spec.from,
        grabBox: spec.grabBox,
        to: spec.to,
        via: spec.via,
        label: spec.via?.length ? 'pie_rotate' : 'pie_drag',
      };
    case 'move':
      return { kind: 'move', to: spec.to, toBox: spec.toBox, label: 'pie_move' };
    case 'type':
      return {
        kind: 'type',
        into: spec.into,
        intoBox: spec.intoBox,
        text: spec.text,
        label: 'pie_type',
      };
  }
}

/**
 * Waypoints along an arc, from the dial geometry the agent perceived.
 *
 * Derived HERE rather than accepted from the agent (spec 03 §4.2). The agent
 * says "turn the knob to upright" and describes where the dial is; if it could
 * pass the waypoints itself it would be shaping the path, and the seam would be
 * gone.
 */
export function arcVia(
  centre: Point,
  radius: number,
  fromAngle: number,
  toAngle: number,
): Point[] {
  const sweep = toAngle - fromAngle;
  const n = Math.max(1, Math.min(12, Math.round(Math.abs(sweep) / (Math.PI / 12))));
  const out: Point[] = [];
  for (let i = 1; i < n; i++) {
    const a = fromAngle + (sweep * i) / n;
    out.push({ x: centre.x + radius * Math.cos(a), y: centre.y + radius * Math.sin(a) });
  }
  return out;
}

/**
 * Deliver one gesture and return its delivery fidelity.
 *
 * The recorder is injected into the *live* page (not via `addInitScript`, which
 * only takes effect on the next navigation) because by the time the agent calls
 * a tool the page is already loaded. `recorderSource()` is a self-guarding IIFE,
 * so re-injecting on every call is a no-op after the first.
 */
export async function deliver(
  page: Page,
  driver: PIEDriver,
  spec: GestureSpec,
): Promise<Delivered> {
  await page.evaluate(recorderSource());
  await page.evaluate(keyRecorderSource());
  const { delivery, typing, intended, delivered } = await executePlan(page, driver, [
    stepFor(spec),
  ]);
  return {
    fidelity: delivery[0] ?? null,
    typingFidelity: typing[0] ?? null,
    delivered: delivered[0] ?? [],
    intended: intended[0] ?? [],
  };
}

/**
 * Read the target's verdict and score. Called by the ORCHESTRATOR, never handed
 * to the agent as a tool (spec 02 §5.1) — a self-reported "I solved it" would
 * inflate the solve rate.
 *
 * Waits for an in-flight server verdict first, exactly as `@pie/lab`'s runner
 * does (spec 04 §4). Eleven of the families verify server-side, and the bridge
 * reports `verdict: 'undetermined'` for as long as that round trip is open. A
 * read through it records `undetermined` — which in a run record is
 * indistinguishable from a challenge that genuinely never resolved, so every
 * agent trial on those families could lose its result to a race the agent never
 * caused. The runner has waited since spec 04; the MCP path did not, and that is
 * the path every measured agent trial takes.
 *
 * The 10 s cap and the swallowed timeout match the runner: a verdict that never
 * arrived is a fact about the trial, and the state read afterwards still says
 * `undetermined`, which is then the honest answer rather than a guessed one.
 */
export async function readTargetState(page: Page): Promise<TargetState | null> {
  // The page's own pointerup handler runs first, and it is what SETS `pending`.
  // Without this the wait below can pass in the gap before the fetch starts,
  // which is the same race one layer earlier.
  await page.waitForTimeout(120);
  await page
    .waitForFunction(() => window.__pie_target?.pending !== true, undefined, { timeout: 10_000 })
    .catch(() => {});
  return page.evaluate(() => window.__pie_target?.getState() ?? null);
}
