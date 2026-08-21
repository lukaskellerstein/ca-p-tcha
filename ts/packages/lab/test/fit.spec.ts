/**
 * Definition of Done — Phase 2 (PIE §5.4).
 *
 * The end-to-end "capture a 5 s slider drag" leg of the DoD needs a browser and
 * a hand; it lives in `test/lab.e2e.spec.ts`, which drives the real capture page
 * through Playwright. Everything checkable without a browser is here.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fitProfile, fitProfileWithReport, fitTrace, MIN_TRACES } from '@pie/lab';
import { validateProfile } from '@pie/lab';
import { synthesizeHumanTraces } from '@pie/core';
import { recorderSource } from '@pie/core';
import { analyze } from '@pie/core';
import { bezierAt, chordFrame, toChordFrac } from '@pie/core';
import { minJerkDisplacement } from '@pie/core';
import type { RawTrace, Sample } from '@pie/core';

const TRACES = synthesizeHumanTraces(60, 'capture-spec');

/** Every numeric leaf of an object, with its path. */
function leaves(obj: unknown, path = ''): [string, unknown][] {
  if (obj === null || typeof obj !== 'object') return [[path, obj]];
  const out: [string, unknown][] = [];
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    out.push(...leaves(v, path ? `${path}.${k}` : k));
  }
  return out;
}

describe('Phase 2 — capture and profile schema', () => {
  it('the committed calibrated profile validates against the schema', () => {
    // Guards the shipped artifact, not just freshly fitted output: a schema
    // change that invalidates data/profiles/ must fail here.
    const calibrated = JSON.parse(
      readFileSync('../data/profiles/ref-synthetic-0001.calibrated.json', 'utf8'),
    );
    expect(validateProfile(calibrated).errors).toEqual([]);
  });

  it('emits a profile that validates against schema/kinematic-profile.schema.json', () => {
    const profile = fitProfile(TRACES, { source: 'synthetic-fixture' });
    const result = validateProfile(profile);
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it('populates every field: no NaN, no undefined, no null anywhere', () => {
    const profile = fitProfile(TRACES, { source: 'synthetic-fixture' });
    for (const [path, value] of leaves(profile)) {
      expect(value, `${path} is nullish`).not.toBeUndefined();
      expect(value, `${path} is null`).not.toBeNull();
      if (typeof value === 'number') {
        expect(Number.isFinite(value), `${path} = ${value}`).toBe(true);
      }
    }
  });

  it('refuses to fit fewer than 20 traces and warns below 50', () => {
    expect(() => fitProfile(TRACES.slice(0, MIN_TRACES - 1))).toThrow(/>= 20 traces/);
    const { warnings } = fitProfileWithReport(TRACES.slice(0, 25), {
      source: 'synthetic-fixture',
    });
    expect(warnings.join(' ')).toMatch(/recommended >= 50/);
  });

  it('refuses to mix gesture types', () => {
    const mixed: RawTrace[] = [
      ...TRACES.slice(0, 30),
      { ...TRACES[0], meta: { ...TRACES[0].meta, gesture: 'move' as const } },
    ];
    expect(() => fitProfile(mixed)).toThrow(/mixed gestures/);
  });

  it('proves coalesced events are being read: median_sample_interval_ms < 12', () => {
    const profile = fitProfile(TRACES, { source: 'synthetic-fixture' });
    // ~16.7 ms would mean the capture is frame-limited and describes the
    // compositor rather than the hand.
    expect(profile.metadata.capture.median_sample_interval_ms).toBeLessThan(12);
  });

  it('records units and provenance in the metadata', () => {
    const profile = fitProfile(TRACES, { source: 'synthetic-fixture' });
    expect(profile.metadata.units.velocity).toBe('px/s');
    expect(profile.metadata.units.curvature).toBe('1/px');
    expect(profile.metadata.source).toBe('synthetic-fixture');
    expect(profile.metadata.trace_count).toBe(60);
  });

  it('recovers known Bezier control points from a trace drawn on that Bezier', () => {
    // Ground truth in the chord frame. If the fitter cannot invert its own
    // forward model, every geometry number in the profile is decoration.
    const A = { x: 200, y: 400 };
    const B = { x: 620, y: 470 };
    const f = chordFrame(A, B);
    const truth1 = { along: 0.3, perp: 0.12 };
    const truth2 = { along: 0.72, perp: 0.05 };
    const c1 = {
      x: A.x + f.L * (truth1.along * f.ux + truth1.perp * f.nx),
      y: A.y + f.L * (truth1.along * f.uy + truth1.perp * f.ny),
    };
    const c2 = {
      x: A.x + f.L * (truth2.along * f.ux + truth2.perp * f.nx),
      y: A.y + f.L * (truth2.along * f.uy + truth2.perp * f.ny),
    };
    const bez = { p0: A, c1, c2, p3: B };

    // Traverse it with a min-jerk speed profile so the samples are not
    // uniformly spaced in the Bezier parameter — that is the case the
    // reparameterisation rounds exist for.
    const T = 700;
    const samples: Sample[] = [];
    for (let t = 0; t <= T; t += 6) {
      const u = minJerkDisplacement(t, { amplitude_px: 1, onset_ms: 0, duration_ms: T });
      const p = bezierAt(bez, u);
      samples.push({ x: p.x, y: p.y, t });
    }
    const trace: RawTrace = {
      samples,
      meta: {
        device_hint: 'trackpad',
        viewport: { w: 1512, h: 982 },
        dpr: 2,
        coalesced_events_used: true,
        pointer_type: 'mouse',
        gesture: 'drag',
      },
    };

    const fit = fitTrace(trace);
    expect(fit.cp1.along).toBeCloseTo(truth1.along, 1);
    expect(fit.cp1.perp).toBeCloseTo(truth1.perp, 1);
    expect(fit.cp2.along).toBeCloseTo(truth2.along, 1);
    expect(fit.cp2.perp).toBeCloseTo(truth2.perp, 1);
    // A path drawn exactly on a Bezier has no drift left over.
    expect(fit.drift_amplitude_frac_chord).toBeLessThan(0.002);
  });

  it('canonicalises the bow direction so both sides fold onto one distribution', () => {
    const A = { x: 200, y: 400 };
    const B = { x: 620, y: 400 };
    const mk = (sign: number): RawTrace => {
      const f = chordFrame(A, B);
      const bez = {
        p0: A,
        c1: {
          x: A.x + f.L * (0.3 * f.ux + sign * 0.1 * f.nx),
          y: A.y + f.L * (0.3 * f.uy + sign * 0.1 * f.ny),
        },
        c2: {
          x: A.x + f.L * (0.7 * f.ux + sign * 0.08 * f.nx),
          y: A.y + f.L * (0.7 * f.uy + sign * 0.08 * f.ny),
        },
        p3: B,
      };
      const samples: Sample[] = [];
      for (let t = 0; t <= 700; t += 6) {
        const u = minJerkDisplacement(t, { amplitude_px: 1, onset_ms: 0, duration_ms: 700 });
        const p = bezierAt(bez, u);
        samples.push({ x: p.x, y: p.y, t });
      }
      return {
        samples,
        meta: {
          device_hint: 'trackpad',
          viewport: { w: 1512, h: 982 },
          dpr: 2,
          coalesced_events_used: true,
          pointer_type: 'mouse',
          gesture: 'drag',
        },
      };
    };
    const left = fitTrace(mk(+1));
    const right = fitTrace(mk(-1));
    // Mirror images must produce the same fitted profile contribution.
    expect(right.cp1.perp).toBeCloseTo(left.cp1.perp, 2);
    expect(right.cp1.perp).toBeGreaterThan(0);
  });

  it('detects quantisation mode from the traces', () => {
    const mouse = fitProfile(synthesizeHumanTraces(25, 'q-int'), { source: 'synthetic-fixture' });
    const pad = fitProfile(synthesizeHumanTraces(25, 'q-sub', { quantizeToIntegers: false }), {
      source: 'synthetic-fixture',
    });
    expect(mouse.noise.quantization).toBe('integer_delta');
    expect(pad.noise.quantization).toBe('subpixel');
  });
});

describe('Phase 2 — page recorder', () => {
  /**
   * The recorder is serialised into the page, so it is exercised here the same
   * way: evaluate the emitted source against a hand-built DOM stub. This checks
   * the parts that matter — coalesced-event expansion, timestamp normalisation,
   * device inference — without needing a browser.
   */
  function runRecorderInStub(): {
    handle: {
      start(o?: unknown): void;
      stop(): RawTrace;
      coalescedSupported(): boolean;
    };
    fire: (type: string, ev: unknown) => void;
    warnings: string[];
  } {
    const listeners: Record<string, ((e: unknown) => void)[]> = {};
    const documentStub = {
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        (listeners[type] ??= []).push(fn);
      },
      querySelector: () => null,
    };
    const windowStub: Record<string, unknown> = {
      innerWidth: 1512,
      innerHeight: 982,
      devicePixelRatio: 2,
    };
    const warnings: string[] = [];
    const consoleStub = { warn: (m: string) => warnings.push(m) };
    // The recorder feature-detects via PointerEvent.prototype.getCoalescedEvents.
    const PointerEventStub = { prototype: { getCoalescedEvents: () => [] } };

    const fn = new Function(
      'window',
      'document',
      'PointerEvent',
      'console',
      recorderSource(),
    ) as (w: unknown, d: unknown, p: unknown, c: unknown) => void;
    fn(windowStub, documentStub, PointerEventStub, consoleStub);

    return {
      handle: windowStub.__pie_recorder as never,
      fire: (type, ev) => (listeners[type] ?? []).forEach((f) => f(ev)),
      warnings,
    };
  }

  it('expands coalesced events and normalises t to zero', () => {
    const { handle, fire } = runRecorderInStub();
    expect(handle.coalescedSupported()).toBe(true);
    handle.start({ gesture: 'drag' });

    fire('pointerdown', { pointerType: 'mouse', clientX: 10, clientY: 20, timeStamp: 1000 });
    fire('pointermove', {
      pointerType: 'mouse',
      clientX: 14,
      clientY: 22,
      timeStamp: 1016,
      getCoalescedEvents: () => [
        { clientX: 11, clientY: 20, timeStamp: 1004 },
        { clientX: 12, clientY: 21, timeStamp: 1008 },
        { clientX: 14, clientY: 22, timeStamp: 1016 },
      ],
    });
    const trace = handle.stop();

    // Four samples, not two: without coalesced expansion the two intermediate
    // device reports are lost and the capture is frame-limited.
    expect(trace.samples.map((s) => s.t)).toEqual([0, 4, 8, 16]);
    expect(trace.samples[0]).toEqual({ x: 10, y: 20, t: 0 });
    expect(trace.meta.coalesced_events_used).toBe(true);
    expect(trace.meta.gesture).toBe('drag');
    expect(trace.meta.viewport).toEqual({ w: 1512, h: 982 });
  });

  it('infers trackpad from fractional coordinates and mouse from integers', () => {
    const int = runRecorderInStub();
    int.handle.start({});
    int.fire('pointermove', { pointerType: 'mouse', clientX: 5, clientY: 6, timeStamp: 1 });
    int.fire('pointermove', { pointerType: 'mouse', clientX: 7, clientY: 9, timeStamp: 9 });
    expect(int.handle.stop().meta.device_hint).toBe('mouse');

    const frac = runRecorderInStub();
    frac.handle.start({});
    frac.fire('pointermove', { pointerType: 'mouse', clientX: 5.5, clientY: 6, timeStamp: 1 });
    frac.fire('pointermove', { pointerType: 'mouse', clientX: 7.25, clientY: 9, timeStamp: 9 });
    expect(frac.handle.stop().meta.device_hint).toBe('trackpad');
  });

  it('produces a trace the analyser accepts', () => {
    const { handle, fire } = runRecorderInStub();
    handle.start({});
    for (let i = 0; i < 80; i++) {
      fire('pointermove', {
        pointerType: 'mouse',
        clientX: 100 + Math.round(i * 3.5),
        clientY: 200 + Math.round(Math.sin(i / 9) * 12),
        timeStamp: 500 + i * 8,
      });
    }
    const trace = handle.stop();
    const k = analyze(trace.samples);
    expect(k.scalars.duration_ms).toBeGreaterThan(500);
    expect(k.scalars.peak_velocity_px_s).toBeGreaterThan(100);
  });
});

describe('chord frame', () => {
  it('round-trips world <-> chord fractions', () => {
    const f = chordFrame({ x: 100, y: 100 }, { x: 400, y: 300 });
    const p = { x: 250, y: 260 };
    const frac = toChordFrac(f, p);
    const back = {
      x: f.a.x + f.L * (frac.along * f.ux + frac.perp * f.nx),
      y: f.a.y + f.L * (frac.along * f.uy + frac.perp * f.ny),
    };
    expect(back.x).toBeCloseTo(p.x, 9);
    expect(back.y).toBeCloseTo(p.y, 9);
  });
});
