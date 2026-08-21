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
import { recorderSource } from '@pie/core';
import {
  type Box,
  type DeliveryFidelity,
  executePlan,
  type GestureStep,
  type PIEDriver,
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
  | { kind: 'drag'; from: Point; to: Point; grabBox?: Box }
  | { kind: 'move'; to: Point; toBox?: Box };

/** What one delivered gesture produced, for the record as well as the tool result. */
export type Delivered = {
  fidelity: DeliveryFidelity | null;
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
        label: 'pie_drag',
      };
    case 'move':
      return { kind: 'move', to: spec.to, toBox: spec.toBox, label: 'pie_move' };
  }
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
  const { delivery, intended, delivered } = await executePlan(page, driver, [stepFor(spec)]);
  return {
    fidelity: delivery[0] ?? null,
    delivered: delivered[0] ?? [],
    intended: intended[0] ?? [],
  };
}

/**
 * Read the target's verdict and score. Called by the ORCHESTRATOR, never handed
 * to the agent as a tool (spec 02 §5.1) — a self-reported "I solved it" would
 * inflate the solve rate.
 */
export async function readTargetState(page: Page): Promise<TargetState | null> {
  return page.evaluate(() => window.__pie_target?.getState() ?? null);
}
