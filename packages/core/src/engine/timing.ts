/**
 * Stage B — Timing (PIE §6.3).
 *
 * Speed is modelled as a sum of minimum-jerk submovements. The staggered onsets
 * are what produce the left-skewed velocity profile and a `time_to_peak_frac`
 * near 0.34: the human shape falls out of the model as a *consequence* rather
 * than being imposed. Nothing here ever writes a symmetric bell.
 */

import type { KinematicProfile, Theta } from '../types.js';
import { minJerkSpeed, type SubmovementSpec } from './minjerk.js';
import type { Rng } from './prng.js';

/** §6.3: N is clamped to this range. */
export const SUBMOVEMENT_LIMITS = { min: 1, max: 5 } as const;

/**
 * Structural choices that are not statistics. Each corrective takes a random
 * share of what the previous ones left, and runs shorter than the primary —
 * the spec's "amplitudes splitting the remaining L_arc - D_1, durations shorter
 * than T_1". These bound the shares; the *distributions* they perturb all come
 * from the profile.
 */
const BASE_PRIMARY_DURATION_FRAC = 0.55;
const CORRECTIVE_SHARE = { lo: 0.4, hi: 0.85 } as const;
/**
 * Divisor in the corrective's duration law. peak_k/peak_1 works out as
 * `sqrt(D_k/D_1) / speedRatio`, so this bounds how brisk a correction is
 * relative to the reach it corrects.
 */
const CORRECTIVE_SPEED_RATIO = { lo: 0.55, hi: 1.0 } as const;
const CORRECTIVE_STAGGER = { lo: 0.05, hi: 0.16 } as const;

export type PauseSpec = { at_ms: number; duration_ms: number };

export type Schedule = {
  submovements: SubmovementSpec[];
  /** Wall-clock span of the gesture including pauses, ms. */
  duration_ms: number;
  /** Span of the moving part, ms. */
  move_duration_ms: number;
  pauses: PauseSpec[];
  /** Amplitude the schedule was built to cover, px. */
  arc_length_px: number;
};

/**
 * Draw a submovement schedule.
 *
 * `arcLengthPx` is the length of the Bezier from Stage A — the geometry is
 * decided first and the timing is fitted to it, never the other way round.
 * `chordPx` is |AB|, the frame that `overshoot_frac_chord` is expressed in.
 */
export function buildSchedule(
  rng: Rng,
  profile: KinematicProfile,
  theta: Theta,
  arcLengthPx: number,
  chordPx: number,
): Schedule {
  const t = profile.timing;

  // kappa_v is a speed scale, so it divides the duration: a faster gesture
  // covers the same path in less time. duration_ms and peak_velocity_px_s are
  // both fit targets and they pull on this knob in opposite directions, which
  // is exactly the trade-off the calibrator exists to settle.
  const drawnDuration = Math.max(60, rng.normal(t.duration_ms, 60, 20_000));
  const totalDuration = drawnDuration / Math.max(0.05, theta.kappa_v);

  // Pauses eat into the moving part rather than extending the gesture: the
  // profile's duration_ms was measured on human traces that already contained
  // their pauses.
  const pauses = drawPauses(rng, profile, totalDuration);
  const pauseTotal = pauses.reduce((acc, p) => acc + p.duration_ms, 0);
  const moveDuration = Math.max(50, totalDuration - pauseTotal);

  // GENERATED submovements, which is not the same quantity as the profile's
  // `submovement_count` — that counts submovements the analyser could *detect*
  // (prominence >= 10% of peak, >= 60 ms apart), and small correctives merge
  // into their primary under that test. Feeding the detected count straight back
  // in under-generates.
  //
  // Hence the floor of 2: a single minimum-jerk kernel is exactly symmetric
  // about its midpoint, so an N=1 gesture has time_to_peak_frac = 0.50 by
  // construction — the symmetric-bell signature §5.3 and §10 both single out.
  // Two submovements still usually *measure* as one, which is what the profile
  // says a human looks like.
  const n = Math.min(
    SUBMOVEMENT_LIMITS.max,
    Math.max(2, Math.round(rng.normal(t.submovement_count))),
  );

  // Normalised time in [0, 1]; scaled to ms once the span is known.
  // kappa_T is a *multiplier* on the nominal primary-duration fraction, so that
  // theta = 1 is a sensible starting point for the optimiser (§6.6) rather than
  // "the primary submovement spans the entire gesture", which would start the
  // search at a symmetric bell — the one shape §5.3 warns against.
  const kappaT = Math.min(1.5, Math.max(0.05, theta.kappa_T * BASE_PRIMARY_DURATION_FRAC));

  // TRUNCATED AT 1 ON PURPOSE. The analyser measures primary_amplitude_frac as
  // arc length covered by the primary over total path length, so it cannot
  // exceed 1 — but it is stored as an unbounded normal, and for a profile like
  // {mu 0.90, sigma 0.16} more than a quarter of naive draws land above 1. Each
  // of those makes the correctives run *backwards*, which manufactures 2.6% of
  // chord in overshoot and costs three sigma of path efficiency, against a
  // profile whose measured overshoot is zero.
  const primaryFrac = rng.normal(t.primary_amplitude_frac, 0.2, 1);

  // Overshoot is generated from the field that measures it, rather than falling
  // out of a distribution tail. It only materialises when the primary already
  // covers nearly the whole path — which is the situation in which a hand
  // actually overshoots: a fast, confident ballistic move that goes too far.
  const overshootPx =
    chordPx * Math.max(0, rng.normal(profile.geometry.overshoot_frac_chord, 0, 0.4));

  const specs: { amp: number; onset: number; dur: number }[] = [];
  specs.push({ amp: arcLengthPx * primaryFrac + overshootPx, onset: 0, dur: kappaT });

  // What the primary did not cover. Negative when the primary overshot, in
  // which case the correctives retract.
  let remaining = (arcLengthPx - specs[0].amp) * Math.max(0, theta.kappa_corr);
  for (let k = 1; k < n; k++) {
    const share = k === n - 1 ? 1 : rng.uniform(CORRECTIVE_SHARE.lo, CORRECTIVE_SHARE.hi);
    const amp = remaining * share;
    remaining -= amp;
    const onset =
      rng.normal(t.corrective_onset_frac, 0.05, 1.4) +
      (k - 1) * rng.uniform(CORRECTIVE_STAGGER.lo, CORRECTIVE_STAGGER.hi);

    // Duration scales as the SQUARE ROOT of amplitude — the minimum-jerk
    // relation at constant peak acceleration, T ~ sqrt(D).
    //
    // Both the obvious alternatives are wrong, in opposite directions. A fixed
    // fraction of T_1 makes a corrective that happens to carry 30% of the
    // distance *faster* than the ballistic reach it is correcting, and the
    // global velocity peak lands inside the correction (time_to_peak_frac near
    // 0.9). Scaling T_k linearly with D_k over-corrects: peak_k/peak_1 then
    // collapses to a constant, every corrective clears the analyser's 10%
    // prominence test whatever its size, and kappa_corr — the calibrator's only
    // handle on submovement_count — stops doing anything at all.
    //
    // With sqrt scaling, peak_k/peak_1 = sqrt(D_k/D_1) / speedRatio: small
    // corrections are slow and merge into their primary, large ones are visible
    // but never outrun it.
    const speedRatio = rng.uniform(CORRECTIVE_SPEED_RATIO.lo, CORRECTIVE_SPEED_RATIO.hi);
    const ampRatio = Math.abs(amp) / Math.max(1e-6, Math.abs(specs[0].amp));
    const dur = Math.min(
      1.2 * kappaT,
      Math.max(0.12 * kappaT, (kappaT * Math.sqrt(ampRatio)) / speedRatio),
    );
    specs.push({ amp, onset, dur });
  }

  // Normalise so the last submovement finishes exactly at the end of the span.
  const rawSpan = Math.max(...specs.map((s) => s.onset + s.dur));
  const scale = moveDuration / rawSpan;

  const submovements: SubmovementSpec[] = specs.map((s) => ({
    amplitude_px: s.amp,
    onset_ms: s.onset * scale,
    duration_ms: Math.max(1, s.dur * scale),
  }));

  return {
    submovements,
    duration_ms: moveDuration + pauseTotal,
    move_duration_ms: moveDuration,
    pauses,
    arc_length_px: arcLengthPx,
  };
}

function drawPauses(rng: Rng, profile: KinematicProfile, totalDuration: number): PauseSpec[] {
  const p = profile.pauses;
  const count = Math.max(0, Math.round(rng.normal(p.count)));
  if (count === 0 || !(p.duration_ms.mu > 0)) return [];
  const out: PauseSpec[] = [];
  let budget = totalDuration * 0.5; // never let pauses eat the whole gesture
  for (let i = 0; i < count; i++) {
    const dur = Math.max(20, rng.normal(p.duration_ms, 20, 2000));
    if (dur > budget) break;
    budget -= dur;
    // Placed in the interior; a "pause" at either end is dwell, not a pause.
    out.push({ at_ms: rng.uniform(0.15, 0.85), duration_ms: dur });
  }
  return out.sort((a, b) => a.at_ms - b.at_ms);
}

/** Arc length as a function of wall-clock time. */
export type SProfile = {
  /** Total wall-clock span including pauses, ms. */
  total_ms: number;
  /** Arc length at time `tMs`, px. May exceed arc_length_px transiently (overshoot). */
  at(tMs: number): number;
  /** The 1 ms integration grid, exposed for diagnostics and plots. */
  grid: { t: Float64Array; s: Float64Array };
};

/**
 * Integrate the schedule to `s(t)` by cumulative trapezoid on a 1 ms grid,
 * rescale so `s(T_move) === arcLength` exactly, then splice in the pauses as
 * plateaus where `s` is held constant.
 */
export function integrateSchedule(schedule: Schedule): SProfile {
  const nMove = Math.max(2, Math.ceil(schedule.move_duration_ms) + 1);
  const sMove = new Float64Array(nMove);

  let prevV = speedAt(0, schedule.submovements);
  for (let i = 1; i < nMove; i++) {
    const v = speedAt(i, schedule.submovements);
    // dt = 1 ms = 0.001 s, and v is px/s.
    sMove[i] = sMove[i - 1] + ((v + prevV) / 2) * 0.001;
    prevV = v;
  }

  // §6.3: rescale so the path is covered exactly. The submovement amplitudes
  // are draws and will not sum to the Bezier's length on their own.
  const reached = sMove[nMove - 1];
  if (Math.abs(reached) > 1e-9) {
    const f = schedule.arc_length_px / reached;
    for (let i = 0; i < nMove; i++) sMove[i] *= f;
  }

  // Splice pauses in. Each is a plateau of `duration_ms` at a fraction of the
  // moving timeline.
  const tOut: number[] = [];
  const sOut: number[] = [];
  const stops = schedule.pauses
    .map((p) => ({ idx: Math.round(p.at_ms * (nMove - 1)), duration: p.duration_ms }))
    .sort((a, b) => a.idx - b.idx);

  let shift = 0;
  let next = 0;
  for (let i = 0; i < nMove; i++) {
    tOut.push(i + shift);
    sOut.push(sMove[i]);
    while (next < stops.length && stops[next].idx === i) {
      shift += stops[next].duration;
      tOut.push(i + shift);
      sOut.push(sMove[i]);
      next++;
    }
  }

  const t = Float64Array.from(tOut);
  const s = Float64Array.from(sOut);
  const total = t[t.length - 1];

  return {
    total_ms: total,
    grid: { t, s },
    at(tMs: number): number {
      if (tMs <= t[0]) return s[0];
      if (tMs >= total) return s[s.length - 1];
      // Binary search: the grid is monotone in t (plateaus repeat s, not t).
      let lo = 0;
      let hi = t.length - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (t[mid] <= tMs) lo = mid;
        else hi = mid;
      }
      const span = t[hi] - t[lo];
      if (!(span > 0)) return s[lo];
      return s[lo] + ((s[hi] - s[lo]) * (tMs - t[lo])) / span;
    },
  };
}

/** Summed speed of all submovements at `tMs`, px/s. */
export function speedAt(tMs: number, submovements: readonly SubmovementSpec[]): number {
  let v = 0;
  for (const sm of submovements) v += minJerkSpeed(tMs, sm);
  return v;
}
