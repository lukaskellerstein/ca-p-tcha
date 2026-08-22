/**
 * The trace sink — what the page actually saw, kept for the offline
 * discriminator (spec 02 §7.1).
 *
 * The solve/flag pair comes from the target's own detector, but the *secondary*
 * metric is an AUC against a held-out human population, and that needs the
 * delivered samples themselves. They exist only inside this process, for the
 * moment between the driver dispatching them and the tool result being
 * serialised, so they are appended here or they are gone.
 *
 * One JSONL line per gesture, under `reports/exp02/traces/` — gitignored,
 * because a trace is raw motion and only aggregates are publishable
 * (`.claude/rules/13-research-ethics.md`).
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Sample } from '@pie/core';
import type { DeliveryFidelity } from '@pie/lab';

export type TraceRecord = {
  run_id: string;
  /** Which action tool delivered it — `pie` or `robotic` (the negative control). */
  arm: string;
  gesture_index: number;
  /**
   * `type` carries no samples: a keystroke sequence has no path, so the trace
   * row exists for the record (which arm typed, under which seed) and the
   * discriminator skips it. Scoring an empty sample array as a gesture would
   * quietly add a zero-length "movement" to every text trial.
   */
  kind: 'click' | 'drag' | 'move' | 'type';
  profile_id: string;
  /** The seed this gesture was actually drawn from. */
  seed: string;
  /** The run's root seed; with `gesture_index` it re-derives `seed`. */
  run_seed: string;
  fidelity: DeliveryFidelity | null;
  /** What the page's recorder observed — the trace a detector would score. */
  delivered: Sample[];
};

/**
 * Where traces are written, or null when trace capture is off.
 *
 * Off by default: the smoke run and any manual poke at the server should not
 * silently accumulate files. The orchestrator turns it on by passing a run id,
 * which is also what ties a trace file to a trial record.
 */
export function traceFile(repoRoot: string, runId: string | undefined): string | null {
  if (!runId) return null;
  const dir = resolve(repoRoot, 'reports/exp02/traces');
  mkdirSync(dir, { recursive: true });
  return resolve(dir, `${runId}.jsonl`);
}

export function appendTrace(file: string | null, record: TraceRecord): void {
  if (!file) return;
  appendFileSync(file, `${JSON.stringify(record)}\n`);
}

/**
 * How many gestures this run has already delivered.
 *
 * The MCP client starts a **fresh server process per tool call**, so a server's
 * in-memory gesture counter is always zero and a fixed `PIE_SEED` would hand
 * every gesture in the run the identical draw — a replay, which is precisely
 * what a generative motor model must not produce (spec 01 §0). The trace file is
 * the only state that survives between those processes, so its length is the
 * offset each new process starts its stream at: fresh motion every gesture,
 * still reproducible from the run's seed.
 */
export function deliveredSoFar(file: string | null): number {
  if (!file || !existsSync(file)) return 0;
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0).length;
}
