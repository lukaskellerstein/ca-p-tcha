/**
 * Produce the repository's reference profile end to end:
 *
 *   synthesise stand-in traces -> data/raw/    (gitignored, §0)
 *   fit                        -> data/profiles/<id>.json
 *   calibrate (Stage E)        -> data/profiles/<id>.calibrated.json
 *
 * The traces come from `src/capture/synthetic-human.ts`, NOT from a human, and
 * the profile is stamped `metadata.source = "synthetic-fixture"` to say so. To
 * build a real profile, capture with `npm run serve` -> /capture, drop the
 * exported traces into data/raw/, and run `npm run fit` then `npm run calibrate`.
 *
 * Deterministic: same seeds in, same profile out.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { calibrate } from '../src/core/calibrate.js';
import { fitProfileWithReport } from '../src/capture/fit.js';
import { assertValidProfile } from '../src/capture/schema.js';
import { synthesizeHumanTraces } from '../src/capture/synthetic-human.js';

const TRACE_COUNT = 60;
const SEED_PREFIX = 'pie-reference-v1';
const PROFILE_ID = 'ref-synthetic-0001';

/**
 * §6.6 specifies M = 200. This uses 400.
 *
 * The round-trip DoD (§6.7) grades theta on an *independent* batch, and the
 * mean of a per-gesture statistic over 200 gestures carries roughly 0.07 sigma
 * of sampling noise. With that much noise on the calibration side and again on
 * the validation side, a bound of 0.25 sigma is a coin-flip on the margins:
 * measured across five held-out batches, M = 200 produced worst residuals of
 * 0.14-0.21 while M = 400 produced 0.11-0.18. Doubling the batch buys the
 * margin for ~15 s of extra optimiser time, once, offline.
 */
const CALIBRATION_M = 400;

const root = resolve(import.meta.dirname, '..');
const rawDir = resolve(root, 'data/raw');
const profileDir = resolve(root, 'data/profiles');
mkdirSync(rawDir, { recursive: true });
mkdirSync(profileDir, { recursive: true });

console.log(`Synthesising ${TRACE_COUNT} stand-in traces (seed prefix "${SEED_PREFIX}")...`);
const traces = synthesizeHumanTraces(TRACE_COUNT, SEED_PREFIX);
writeFileSync(resolve(rawDir, `${SEED_PREFIX}.traces.json`), JSON.stringify(traces));
console.log(`  wrote data/raw/${SEED_PREFIX}.traces.json (gitignored — biometric data stays local)`);

console.log('Fitting profile...');
const { profile, warnings } = fitProfileWithReport(traces, {
  source: 'synthetic-fixture',
  profileId: PROFILE_ID,
  capturedAt: '2026-01-01T00:00:00.000Z',
});
for (const w of warnings) console.warn(`  ! ${w}`);
assertValidProfile(profile);
writeFileSync(resolve(profileDir, `${PROFILE_ID}.json`), JSON.stringify(profile, null, 2) + '\n');
console.log(`  wrote data/profiles/${PROFILE_ID}.json`);
console.log(
  `  duration ${profile.timing.duration_ms.mu.toFixed(0)} ms, ` +
    `peak ${profile.timing.peak_velocity_px_s.mu.toFixed(0)} px/s, ` +
    `chord ${profile.metadata.capture.median_chord_px.toFixed(0)} px, ` +
    `sample interval ${profile.metadata.capture.median_sample_interval_ms.toFixed(1)} ms`,
);

console.log(`Calibrating (Stage E, M=${CALIBRATION_M}, Nelder-Mead <= 60 iterations x2)...`);
const t0 = Date.now();
const calibrated = calibrate(profile, {
  m: CALIBRATION_M,
  maxIterations: 60,
  seedLabel: 'calibrate',
  onIteration: ({ iteration, loss }) => {
    if (iteration % 10 === 0) console.log(`  iter ${String(iteration).padStart(2)}  loss ${loss.toFixed(4)}`);
  },
});
assertValidProfile(calibrated);
writeFileSync(
  resolve(profileDir, `${PROFILE_ID}.calibrated.json`),
  JSON.stringify(calibrated, null, 2) + '\n',
);

console.log(`  done in ${((Date.now() - t0) / 1000).toFixed(1)} s, loss ${calibrated.loss.toFixed(4)}`);
console.log('  theta', calibrated.theta);
console.log('  residuals (sigma units):');
let worst = 0;
for (const [k, v] of Object.entries(calibrated.calibration_residuals)) {
  worst = Math.max(worst, Math.abs(v));
  const flag = Math.abs(v) > 0.25 ? '  <-- exceeds the 0.25 sigma DoD bound' : '';
  console.log(`    ${k.padEnd(24)} ${v.toFixed(3).padStart(8)}${flag}`);
}
console.log(`  worst residual ${worst.toFixed(3)} sigma (§6.7 requires < 0.25)`);
console.log(`  wrote data/profiles/${PROFILE_ID}.calibrated.json`);
