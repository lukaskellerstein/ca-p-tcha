/**
 * The fitter now lives in @pie/core so the browser apps can run it.
 *
 * Two things have to stay true for that move to be safe: the browser reaches
 * the *same* implementation the offline pipeline does, and one profile still
 * describes exactly one gesture kind. The second is what the per-gesture capture
 * studio depends on — it keeps drag and click traces in separate buckets
 * because pooling them is a silent way to fit a distribution over nothing.
 */

import { describe, expect, it } from 'vitest';
import { fitProfile, fitProfileWithReport, MIN_TRACES, synthesizeHumanTraces } from '@pie/core';
import { fitProfile as fitProfileFromLab } from '@pie/lab';
import type { RawTrace } from '@pie/core';

const TRACES = synthesizeHumanTraces(60, 'core-fit-spec');

/** Relabel a trace set as another gesture, keeping the samples untouched. */
function asGesture(traces: readonly RawTrace[], gesture: 'drag' | 'click' | 'move'): RawTrace[] {
  return traces.map((t) => ({ ...t, meta: { ...t.meta, gesture } }));
}

describe('fitter relocation to @pie/core', () => {
  it('is literally the same function @pie/lab exports, not a copy', () => {
    // Identity, not equivalence: a second implementation that merely agrees
    // today is exactly the drift §2 exists to prevent.
    expect(fitProfileFromLab).toBe(fitProfile);
  });

  it('fits a profile without any Node-only dependency in the import graph', () => {
    const profile = fitProfile(TRACES, {
      source: 'synthetic-fixture',
      profileId: 'core-fit-spec',
      capturedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(profile.metadata.trace_count).toBe(60);
    expect(profile.metadata.gesture).toBe('drag');
    expect(profile.timing.duration_ms.mu).toBeGreaterThan(0);
    expect(profile.timing.peak_velocity_px_s.mu).toBeGreaterThan(0);
  });

  it('is deterministic: same traces and same pinned metadata give the same profile', () => {
    const opts = {
      source: 'synthetic-fixture',
      profileId: 'fixed',
      capturedAt: '2026-01-01T00:00:00.000Z',
    } as const;
    expect(JSON.stringify(fitProfile(TRACES, opts))).toBe(
      JSON.stringify(fitProfile(TRACES, opts)),
    );
  });
});

describe('one profile describes one gesture', () => {
  it('stamps the gesture the traces carry', () => {
    const profile = fitProfile(asGesture(TRACES, 'click'), { profileId: 'clicks' });
    expect(profile.metadata.gesture).toBe('click');
  });

  it('refuses a set that mixes gesture kinds', () => {
    const mixed = [...asGesture(TRACES.slice(0, 30), 'drag'), ...asGesture(TRACES.slice(30), 'click')];
    expect(() => fitProfile(mixed, { profileId: 'mixed' })).toThrow(/mixed gestures/i);
  });

  it(`refuses fewer than ${MIN_TRACES} traces rather than fitting noise`, () => {
    expect(() => fitProfile(TRACES.slice(0, MIN_TRACES - 1), { profileId: 'thin' })).toThrow(
      /need >=/i,
    );
  });

  it('warns, rather than throws, between MIN_TRACES and the recommended count', () => {
    const { warnings } = fitProfileWithReport(TRACES.slice(0, MIN_TRACES), {
      profileId: 'few',
    });
    expect(warnings.join(' ')).toMatch(/recommended/i);
  });
});
