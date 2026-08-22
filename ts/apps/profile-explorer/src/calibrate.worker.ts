/**
 * Stage E's theta search, off the main thread.
 *
 * Calibration is not interactive work: on a 24-trace capture it is ~8.5 s at
 * m=60 and ~28.5 s at m=200 in Node, and slower in a browser. Run on the main
 * thread that is a frozen tab for half a minute, which reads as a hang rather
 * than as progress — so it runs here instead, and the page stays live enough to
 * show which iteration it is on.
 *
 * The worker imports the same `calibrate` from @pie/core that
 * `npm run calibrate` uses. A theta produced here and a theta produced offline
 * come from one implementation, which is the only reason it is honest to show
 * this number next to a capture.
 */

import { calibrate, type CalibratedProfile, type KinematicProfile } from '@pie/core';

/** Sent by the page to start a run. */
export type CalibrateRequest = {
  profile: KinematicProfile;
  /** Gestures per residual evaluation. Higher is slower and less noisy. */
  m: number;
  /**
   * Must match the label the page's own live residual panel measures under.
   *
   * A residual is estimated from `m` random draws, so two batches under
   * different labels disagree by a few hundredths of a sigma. That is correct
   * behaviour and completely baffling on screen: the run reports 0.369 and the
   * table next to it reads 0.392. Same label, same draws, one number.
   */
  seedLabel: string;
};

/** Streamed back: one per solver iteration, then exactly one `done` or `error`. */
export type CalibrateResponse =
  | { kind: 'progress'; iteration: number; loss: number }
  | { kind: 'done'; profile: CalibratedProfile; worstResidual: number; elapsedMs: number }
  | { kind: 'error'; message: string };

const post = (msg: CalibrateResponse): void => self.postMessage(msg);

self.onmessage = (ev: MessageEvent<CalibrateRequest>) => {
  const { profile, m, seedLabel } = ev.data;
  const startedAt = performance.now();
  try {
    const calibrated = calibrate(profile, {
      m,
      seedLabel,
      onIteration: ({ iteration, loss }) => post({ kind: 'progress', iteration, loss }),
    });
    // §6.7 grades the max-norm, not the sum the solver minimises, so the number
    // worth showing is the worst single residual rather than `loss`.
    const worstResidual = Math.max(
      ...Object.values(calibrated.calibration_residuals).map(Math.abs),
    );
    post({
      kind: 'done',
      profile: calibrated,
      worstResidual,
      elapsedMs: performance.now() - startedAt,
    });
  } catch (err) {
    post({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
