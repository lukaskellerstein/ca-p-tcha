/**
 * The minimum-jerk kernel (PIE §6.3).
 *
 * A single submovement of amplitude `D` px starting at `onset` ms and lasting
 * `T` ms:
 *
 *     tau  = (t - onset) / T,  clamped to [0, 1]
 *     v(t) = (D / T) * 30 * tau^2 * (1 - tau)^2
 *     x(t) = D * (10 tau^3 - 15 tau^4 + 6 tau^5)
 *
 * The speed peaks at tau = 0.5 with the closed form `1.875 * D / T`. That
 * closed form is the ground truth the Phase 1 analyser is calibrated against
 * (§4.3), which is why the kernel lives in its own dependency-free module:
 * both the generator and the analyser test import it, and they must not drift.
 *
 * Times are in ms; speeds are returned in px/s, per the units table in §3.
 */

export type SubmovementSpec = {
  /** Signed amplitude along the path, px. Negative amplitudes retract (overshoot correction). */
  amplitude_px: number;
  onset_ms: number;
  duration_ms: number;
};

/** Speed contribution of one submovement at time `tMs`, in px/s. */
export function minJerkSpeed(tMs: number, sm: SubmovementSpec): number {
  const tau = (tMs - sm.onset_ms) / sm.duration_ms;
  if (tau <= 0 || tau >= 1) return 0;
  const shape = 30 * tau * tau * (1 - tau) * (1 - tau);
  // (px / ms) * 1000 -> px/s
  return (sm.amplitude_px / sm.duration_ms) * shape * 1000;
}

/** Displacement contributed by one submovement by time `tMs`, in px. */
export function minJerkDisplacement(tMs: number, sm: SubmovementSpec): number {
  const tau = (tMs - sm.onset_ms) / sm.duration_ms;
  if (tau <= 0) return 0;
  if (tau >= 1) return sm.amplitude_px;
  const t3 = tau * tau * tau;
  return sm.amplitude_px * (10 * t3 - 15 * t3 * tau + 6 * t3 * tau * tau);
}

/** Closed-form peak speed of one submovement, px/s. */
export function minJerkPeakSpeed(sm: SubmovementSpec): number {
  return (1.875 * sm.amplitude_px) / (sm.duration_ms / 1000);
}
