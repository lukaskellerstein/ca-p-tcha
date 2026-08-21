/**
 * The trace sink, and the seed positioning that depends on it (spec 02 §5, §7.3).
 *
 * The MCP client starts a fresh server process per tool call, so the server has
 * no memory between gestures. With a fixed run seed and no other state, every
 * gesture in a run would be drawn from the identical stream — a replay, which is
 * the one output a generative motor model must never produce (spec 01 §0). The
 * trace file is the state that survives, so these assertions are really about
 * whether successive gestures can still differ.
 */

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { seedFrom } from '@pie/core';
import { describe, expect, it } from 'vitest';
import { appendTrace, deliveredSoFar, type TraceRecord, traceFile } from '../src/traces.js';

function record(index: number): TraceRecord {
  return {
    run_id: 'test-run',
    arm: 'pie',
    gesture_index: index,
    kind: 'drag',
    profile_id: 'p',
    seed: 'a'.repeat(32),
    run_seed: 'b'.repeat(32),
    fidelity: null,
    delivered: [],
  };
}

describe('trace capture', () => {
  it('is off unless the orchestrator names a run, so stray calls leave no files', () => {
    const root = mkdtempSync(join(tmpdir(), 'pie-traces-'));
    expect(traceFile(root, undefined)).toBeNull();
    // Writing to "off" is a no-op rather than an error: the smoke script and any
    // manual poke at the server share this code path.
    expect(() => appendTrace(null, record(0))).not.toThrow();
    expect(deliveredSoFar(null)).toBe(0);
  });

  it('counts what a run has already delivered, across processes', () => {
    const root = mkdtempSync(join(tmpdir(), 'pie-traces-'));
    const file = traceFile(root, 'test-run');
    expect(file).toBe(resolve(root, 'reports/exp02/traces/test-run.jsonl'));
    expect(deliveredSoFar(file)).toBe(0);

    appendTrace(file, record(0));
    appendTrace(file, record(1));
    expect(deliveredSoFar(file)).toBe(2);
  });

  it('gives successive gestures different seeds from one run seed', () => {
    const root = mkdtempSync(join(tmpdir(), 'pie-traces-'));
    const file = traceFile(root, 'test-run');
    const runSeed = 'c'.repeat(32);

    // What each freshly-started server process would compute for its seed.
    const first = seedFrom(runSeed, deliveredSoFar(file));
    appendTrace(file, record(0));
    const second = seedFrom(runSeed, deliveredSoFar(file));

    expect(first).not.toBe(second);
    // ...and still reproducible: the same run, replayed, draws the same way.
    expect(seedFrom(runSeed, 0)).toBe(first);
    expect(seedFrom(runSeed, 1)).toBe(second);
  });

  it('tolerates a blank line rather than counting it as a gesture', () => {
    const root = mkdtempSync(join(tmpdir(), 'pie-traces-'));
    const file = traceFile(root, 'test-run') as string;
    writeFileSync(file, `${JSON.stringify(record(0))}\n\n`);
    expect(deliveredSoFar(file)).toBe(1);
  });
});
