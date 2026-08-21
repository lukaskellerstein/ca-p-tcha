/**
 * Stage E — calibrate a fitted profile (PIE §6.6).
 *
 *   npm run calibrate                 # calibrates the only profile it can find
 *   npm run calibrate <profile_id>
 *
 * Writes data/profiles/<id>.calibrated.json and reports the round-trip
 * residuals. §6.7 requires every one below 0.25 sigma.
 */

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { calibrate, computeLoss, fitTargets, measureBatch } from '@pie/core';
import { assertValidProfile } from '@pie/lab';
import type { KinematicProfile } from '@pie/core';

const CALIBRATION_M = Number(process.env.PIE_CALIBRATION_M ?? 400);

const root = resolve(import.meta.dirname, '../..'); // ts/scripts -> repo root (data/, reports/ live there)
const profileDir = resolve(root, 'data/profiles');

const requested = process.argv[2];
const candidates = readdirSync(profileDir).filter(
  (f) => f.endsWith('.json') && !f.endsWith('.calibrated.json'),
);
const file = requested
  ? candidates.find((f) => f === `${requested}.json`)
  : candidates.length === 1
    ? candidates[0]
    : undefined;

if (!file) {
  console.error(
    requested
      ? `No data/profiles/${requested}.json`
      : `Specify which profile to calibrate. Found: ${candidates.map((c) => c.replace('.json', '')).join(', ') || '(none)'}`,
  );
  process.exit(1);
}

const profile: KinematicProfile = JSON.parse(readFileSync(resolve(profileDir, file), 'utf8'));
console.log(`Calibrating ${profile.metadata.profile_id} (${profile.metadata.source})`);
console.log(`  M = ${CALIBRATION_M} gestures per evaluation, Nelder-Mead <= 60 iterations x2`);

const t0 = Date.now();
const calibrated = calibrate(profile, {
  m: CALIBRATION_M,
  maxIterations: 60,
  seedLabel: 'calibrate',
  onIteration: ({ iteration, loss }) => {
    if (iteration % 10 === 0) {
      console.log(`  iter ${String(iteration).padStart(3)}  loss ${loss.toFixed(4)}`);
    }
  },
});
assertValidProfile(calibrated);

const out = resolve(profileDir, `${profile.metadata.profile_id}.calibrated.json`);
writeFileSync(out, JSON.stringify(calibrated, null, 2) + '\n');
console.log(`\nDone in ${((Date.now() - t0) / 1000).toFixed(1)} s. Wrote ${out}`);
console.log('  theta', calibrated.theta);

// Validate on a held-out seed sequence: the residuals stored in the profile are
// from the batch the optimiser fitted, and grading a fit on its own training
// set is not a round trip (§6.7).
console.log('\nHeld-out round trip (200 gestures, seeds the calibrator never saw):');
const targets = fitTargets(profile);
const measured = measureBatch(profile, calibrated.theta, { m: 200, seedLabel: 'holdout-verify' });
const { residuals } = computeLoss(measured, targets);
let worst = 0;
for (const [k, v] of Object.entries(residuals)) {
  worst = Math.max(worst, Math.abs(v));
  console.log(`  ${k.padEnd(24)} ${v.toFixed(3).padStart(8)}${Math.abs(v) > 0.25 ? '  <-- OVER 0.25' : ''}`);
}
console.log(`\nworst residual ${worst.toFixed(3)} sigma — ${worst < 0.25 ? 'PASS' : 'FAIL'} (§6.7 requires < 0.25)`);
if (worst >= 0.25) process.exitCode = 1;
