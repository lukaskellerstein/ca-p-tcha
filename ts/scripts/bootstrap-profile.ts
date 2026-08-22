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
import { calibrate } from '@pie/core';
import { fitProfileWithReport } from '@pie/lab';
import { assertValidProfile } from '@pie/lab';
import { fitTypingProfileWithReport, seedFrom, syntheticTypingPopulation, synthesizeHumanTraces } from '@pie/core';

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

const root = resolve(import.meta.dirname, '../..'); // ts/scripts -> repo root (data/, reports/ live there)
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

// ---------------------------------------------------------------------------
// The typing profile (spec 03 §4.1)
// ---------------------------------------------------------------------------

/**
 * The keystroke half, produced the same way and carrying the same caveat.
 *
 * There is no calibration stage here, and there should not be one: Stage E
 * exists because the pointer generator's five free parameters interact in ways
 * that only show up when the analyser measures the output. A typing profile has
 * no free parameters — every field is a distribution the generator draws from
 * directly — so a fitted profile already generates what it describes, which is
 * what `packages/core/test/typing.spec.ts` round-trips.
 *
 * Fitted from `syntheticTyping`, which is NOT a human. Every profile it produces
 * is stamped `synthetic-fixture`, and keystroke dynamics are biometric: a real
 * capture goes to data/raw/ and stays there (spec 03 §0).
 */
const TYPING_PROFILE_ID = 'ref-synthetic-typing-0001';
const TYPING_TRACES = 40;

/**
 * What the stand-in types. Ordinary English, because the digraph effect is a
 * property of *language* — a corpus of random glyphs carries too few common
 * pairs to measure it, and the fitter would honestly report 1.0.
 */
const TYPING_PROMPTS = [
  'the quick harbour lantern',
  'crimson meadow by the river',
  'otter badger sparrow salmon',
  'please send the schedule for next week',
  'seventeen and three make twenty',
  'alex@example.invalid',
];

console.log(`\nSynthesising ${TYPING_TRACES} stand-in typing traces...`);
const typingTraces = syntheticTypingPopulation(
  Array.from({ length: TYPING_TRACES }, (_, i) => TYPING_PROMPTS[i % TYPING_PROMPTS.length]),
  (i) => seedFrom(`${SEED_PREFIX}-typing`, i),
);
writeFileSync(
  resolve(rawDir, `${SEED_PREFIX}-typing.traces.json`),
  JSON.stringify(typingTraces),
);
console.log(`  wrote data/raw/${SEED_PREFIX}-typing.traces.json (gitignored — biometric)`);

console.log('Fitting typing profile...');
const { profile: typing, warnings: typingWarnings } = fitTypingProfileWithReport(typingTraces, {
  profileId: TYPING_PROFILE_ID,
  source: 'synthetic-fixture',
  layoutHint: 'qwerty-synthetic',
});
for (const w of typingWarnings) console.warn(`  ! ${w}`);
writeFileSync(
  resolve(profileDir, `${TYPING_PROFILE_ID}.json`),
  JSON.stringify(typing, null, 2) + '\n',
);
console.log(`  wrote data/profiles/${TYPING_PROFILE_ID}.json`);
console.log(
  `  dwell ${typing.dwell_ms.mu.toFixed(0)}+-${typing.dwell_ms.sigma.toFixed(0)} ms, ` +
    `flight ${typing.flight_ms.mu.toFixed(0)}+-${typing.flight_ms.sigma.toFixed(0)} ms, ` +
    `digraph x${typing.digraph.common_multiplier.toFixed(2)}, ` +
    `corrections ${(typing.corrections.rate_per_char * 100).toFixed(1)}%/char, ` +
    `${typing.metadata.keystroke_count} keystrokes`,
);
