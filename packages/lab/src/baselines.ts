/**
 * Naive baselines — the negative control (PIE §8.5).
 *
 * A lab that cannot detect an obviously-robotic input is not measuring
 * anything. This is the input it must catch: a straight line at constant speed
 * on a metronomic clock, which is what an unsophisticated automation script
 * actually emits.
 *
 * If the discriminator does not score AUC > 0.95 against this, the pipeline is
 * broken and every reassuring number it produced is worthless.
 */

import { Rng } from '@pie/core';
import type { Manifest, Point } from '@pie/core';
export type BaselineOptions = {
  /** Fixed inter-sample interval, ms. Browsers deliver ~16.7 ms without coalescing. */
  intervalMs?: number;
  /** Total duration, ms. Drawn around this if `jitter` is set. */
  durationMs?: number;
  /** Add a little per-gesture variation so the population is not literally identical. */
  jitter?: boolean;
};

/**
 * Straight line, constant velocity, uniform sampling, integer coordinates.
 * Everything §10 lists as a failure mode, on purpose.
 */
export function linearConstantVelocity(
  a: Point,
  b: Point,
  seed: string,
  opts: BaselineOptions = {},
): Manifest {
  const rng = new Rng(seed);
  const interval = opts.intervalMs ?? 16;
  const jitter = opts.jitter !== false;
  const duration = Math.max(
    100,
    (opts.durationMs ?? 600) * (jitter ? rng.uniform(0.85, 1.15) : 1),
  );

  const steps = Math.max(4, Math.round(duration / interval));
  const samples = [];
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    samples.push({
      x: Math.round(a.x + (b.x - a.x) * f),
      y: Math.round(a.y + (b.y - a.y) * f),
      t: i * interval,
    });
  }
  return { samples, seed, profile_id: 'negative-control-linear', gesture: 'drag' };
}
