/**
 * The reference arm (spec 04 §3.2).
 *
 * This arm exists to generate the population every operating point is
 * calibrated against, so its properties are not cosmetic — each one below is a
 * way the calibration silently becomes meaningless.
 *
 * No browser: the seam under test is `makeGesture` / `makeTyping`, which are
 * pure functions of their arguments.
 */

import { readFileSync } from 'node:fs';
import type { CalibratedProfile, TypingProfile } from '@pie/core';
import { describe, expect, it } from 'vitest';
import { applyStandIn } from '../src/arms.js';
import { PIEDriver } from '../src/driver.js';

/** A driver shaped for the reference arm — what `runTrials({ arm: 'stand-in' })` builds. */
function standInDriver(p: CalibratedProfile, seed: string, t?: TypingProfile): PIEDriver {
  const d = new PIEDriver(p, { cdp: true, seed, typing: t });
  applyStandIn(d);
  return d;
}

const profile = JSON.parse(
  readFileSync('../data/profiles/ref-synthetic-0001.calibrated.json', 'utf8'),
) as CalibratedProfile;
const typing = JSON.parse(
  readFileSync('../data/profiles/ref-synthetic-typing-0001.json', 'utf8'),
) as TypingProfile;

const FROM = { x: 120, y: 400 };
const TO = { x: 620, y: 400 };

function drag(seed: string) {
  return standInDriver(profile, seed, typing).makeGesture(FROM, TO, seed, 'drag');
}

describe('the stand-in arm (spec 04 §3.2)', () => {
  it('does not snap the final sample onto the target', () => {
    // THE assertion of this file. A hand lands *near* a target; `puzzle-1`'s
    // `final_error_px` reads exactly that, its finding being that a machine's
    // landing error is suspiciously close to zero. A snapped endpoint would
    // hand the reference population a machine's precision, place /puzzle's cut
    // against it, and produce a calibrated-looking threshold calibrated against
    // a robot.
    const errors: number[] = [];
    for (let i = 0; i < 40; i++) {
      const m = drag((0x51a0 + i).toString(16));
      const last = m.samples[m.samples.length - 1];
      errors.push(Math.hypot(last.x - TO.x, last.y - TO.y));
    }
    // Non-degenerate: essentially none of them land exactly on the target.
    expect(errors.filter((e) => e < 1e-9).length).toBe(0);
    // And still aiming at it: a reference population that misses by 200 px is
    // not a human baseline either, it is a broken generator.
    const median = errors.slice().sort((a, b) => a - b)[Math.floor(errors.length / 2)];
    expect(median).toBeGreaterThan(0);
    expect(median).toBeLessThan(60);
  });

  it('is seeded — same seed reproduces, different seeds diverge', () => {
    // Without this the reference population cannot be regenerated from the
    // recipe recorded in the operating-point file, and the cut becomes a magic
    // number nobody can rebuild.
    const a = drag('a10a');
    const b = drag('a10a');
    const c = drag('b20b');
    expect(a.samples).toEqual(b.samples);
    expect(a.samples).not.toEqual(c.samples);
  });

  it('produces motion, not a straight line at constant speed', () => {
    // If the reference population looked like the negative control, every cut
    // calibrated against it would accept the negative control.
    const m = drag('c30c');
    const xs = m.samples.map((s) => s.x);
    const ys = m.samples.map((s) => s.y);
    // Lateral deviation from the chord: a straight line has none.
    const maxPerp = Math.max(...ys.map((y) => Math.abs(y - FROM.y)));
    expect(maxPerp).toBeGreaterThan(0);
    // Non-constant speed.
    const speeds: number[] = [];
    for (let i = 1; i < m.samples.length; i++) {
      const dt = m.samples[i].t - m.samples[i - 1].t;
      if (dt > 0) speeds.push(Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]) / dt);
    }
    const mean = speeds.reduce((s, v) => s + v, 0) / speeds.length;
    const sd = Math.sqrt(
      speeds.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, speeds.length - 1),
    );
    expect(sd / mean).toBeGreaterThan(0.1);
  });

  it('is NOT the engine under test', () => {
    // The circularity guard, asserted rather than trusted: a cut calibrated on
    // a population the generative engine produced would place the threshold so
    // as to accept exactly the thing being measured, and the resulting 0% flag
    // rate would be arithmetic rather than a finding (spec 04 §3.2).
    const standIn = drag('d40d');
    const pie = new PIEDriver(profile, { cdp: true, seed: 'd40d', typing }).makeGesture(
      FROM,
      TO,
      'd40d',
      'drag',
    );
    expect(standIn.samples).not.toEqual(pie.samples);
    expect(standIn.profile_id).toBe('stand-in');
    expect(pie.profile_id).not.toBe('stand-in');
  });

  it('types with a rhythm, rebased onto the first keypress', () => {
    const m = standInDriver(profile, 'e50e', typing).makeTyping('hello world', 'e50e');
    expect(m.keys.length).toBe('hello world'.length);
    expect(m.profile_id).toBe('stand-in');
    // Rebased: the manifest's own clock starts at zero, not at a page timestamp.
    expect(m.keys[0].downMs).toBe(0);
    // Monotonic, and each key held for a positive time.
    for (const k of m.keys) expect(k.upMs).toBeGreaterThan(k.downMs);
    for (let i = 1; i < m.keys.length; i++) {
      expect(m.keys[i].downMs).toBeGreaterThanOrEqual(m.keys[i - 1].downMs);
    }
    // And varying: a fixed interval is the robotic control, not a stand-in hand.
    const flights: number[] = [];
    for (let i = 1; i < m.keys.length; i++) flights.push(m.keys[i].downMs - m.keys[i - 1].upMs);
    expect(new Set(flights.map((f) => Math.round(f))).size).toBeGreaterThan(1);
  });
});
