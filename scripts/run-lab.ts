/**
 * Run the red-team lab end to end and write lab/report.html (PIE §8.4).
 *
 *   npm run serve          # in another shell — the target must be up
 *   npm run lab
 *
 * Environment:
 *   PIE_TARGET_URL   default http://localhost:3000  (§0: localhost by default)
 *   PIE_TRIALS       default 30
 *   PIE_HEADLESS     "0" to watch it run
 *   PIE_CDP          "1" to dispatch through a raw CDP session with timestamps
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { loadConfig } from '../src/config.js';
import { LocalSliderAdapter } from '../src/lab/adapter.js';
import { runTrials, summarize } from '../src/lab/runner.js';
import { featureVector, runDiscriminator } from '../src/lab/discriminator.js';
import { renderReport } from '../src/lab/report.js';
import { linearConstantVelocity } from '../src/lab/baselines.js';
import { generateManifest } from '../src/core/generate.js';
import { seedFrom } from '../src/core/prng.js';
import { analyze, trimToMovement } from '../src/kinematics/features.js';
import { synthesizeHumanTraces } from '../src/capture/synthetic-human.js';
import type { CalibratedProfile, RawTrace } from '../src/types.js';

const config = loadConfig();
const root = resolve(import.meta.dirname, '..');
const profilePath = resolve(root, 'data/profiles/ref-synthetic-0001.calibrated.json');
const profile: CalibratedProfile = JSON.parse(readFileSync(profilePath, 'utf8'));

/**
 * Held-out human traces.
 *
 * A different seed prefix from the one the profile was fitted on, so the
 * discriminator is not scored against its own training data. With a real
 * capture, hold back 30% of `data/raw/` here instead.
 */
const HELD_OUT_HUMAN = 240;
const humanTraces: RawTrace[] = synthesizeHumanTraces(HELD_OUT_HUMAN, 'heldout-human');

console.log(`Target      ${config.targetUrl}`);
console.log(`Profile     ${profile.metadata.profile_id} (${profile.metadata.source})`);
console.log(`Trials      ${config.trials}${config.cdp ? ' (CDP dispatch)' : ''}`);

const notes: string[] = [];
if (profile.metadata.source === 'synthetic-fixture') {
  notes.push(
    'Profile provenance is synthetic-fixture: the "human" traces are the sigma-lognormal ' +
      'stand-in, not recorded people. Every AUC below is a statement about the pipeline.',
  );
}

// ---------------------------------------------------------------------------
// Offline discriminator (§8.3) — no browser needed.
// ---------------------------------------------------------------------------
console.log('\nTraining discriminator...');

// Match the chord distribution of the human set. Otherwise the classifier
// separates "how far the experimenter dragged" rather than how the pointer moved.
const chords = humanTraces.map((t) => analyze(t.samples).scalars.chord_px);
const origin = { x: 320, y: 520 };
const syntheticGestures = chords.map(
  (c, i) =>
    generateManifest(profile, origin, { x: origin.x + c, y: origin.y }, seedFrom('lab-synth', i))
      .samples,
);
const controlGestures = chords.map(
  (c, i) =>
    linearConstantVelocity(origin, { x: origin.x + c, y: origin.y }, seedFrom('lab-control', i))
      .samples,
);

const humanFeatures = humanTraces.map((t) => featureVector(trimToMovement(t.samples)));
const syntheticFeatures = syntheticGestures.map((s) => featureVector(trimToMovement(s)));
const controlFeatures = controlGestures.map((s) => featureVector(trimToMovement(s)));

const discriminator = runDiscriminator(humanFeatures, syntheticFeatures);
const negativeControlDiscriminator = runDiscriminator(humanFeatures, controlFeatures);

console.log(
  `  PIE vs human      GBT AUC ${discriminator.gbt.auc.toFixed(3)} +/- ${discriminator.gbt.aucSd.toFixed(3)}` +
    `   logistic ${discriminator.logistic.auc.toFixed(3)}`,
);
console.log(
  `  NEGATIVE CONTROL  GBT AUC ${negativeControlDiscriminator.gbt.auc.toFixed(3)}` +
    `   ${negativeControlDiscriminator.gbt.auc > 0.95 ? 'PASS (> 0.95)' : 'FAIL — the lab cannot see an obvious robot'}`,
);
console.log('  worst-offending features:');
for (const f of discriminator.importances.slice(0, 5)) {
  console.log(`    ${f.feature.padEnd(24)} solo AUC ${f.soloAuc.toFixed(3)}`);
}

// ---------------------------------------------------------------------------
// Live trials (§8.2, §8.4)
// ---------------------------------------------------------------------------
console.log('\nRunning live trials...');
const browser = await chromium.launch({ headless: config.headless });
const adapter = new LocalSliderAdapter({ baseUrl: config.targetUrl });

let trials, control;
try {
  trials = await runTrials(browser, adapter, profile, {
    trials: config.trials,
    cdp: config.cdp,
    seed: '1ab1ab1ab1ab1ab1ab1ab1ab1ab1ab1a',
    onTrial: (r) =>
      process.stdout.write(
        `  trial ${String(r.index).padStart(3)}  ${r.verdict.padEnd(13)}` +
          `score ${r.score === null ? '   —' : r.score.toFixed(3)}  ` +
          `delivery ${r.delivery ? (r.delivery.within_tolerance ? 'ok ' : 'OUT') : '  ?'}` +
          `${r.error ? `  ERROR ${r.error}` : ''}\n`,
      ),
  });

  const controlCount = Math.max(5, Math.round(config.trials / 3));
  console.log(`\nRunning ${controlCount} negative-control trials...`);
  control = await runTrials(browser, adapter, profile, {
    trials: controlCount,
    negativeControl: true,
    seed: 'c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0',
    onTrial: (r) =>
      process.stdout.write(
        `  control ${String(r.index).padStart(3)}  ${r.verdict.padEnd(13)}` +
          `score ${r.score === null ? '   —' : r.score.toFixed(3)}\n`,
      ),
  });
} finally {
  await browser.close();
}

const summary = summarize(trials);
const controlSummary = summarize(control);

if (summary.deliveryChecked > 0 && summary.deliveryWithinTolerance < summary.deliveryChecked) {
  notes.push(
    `Delivery fidelity failed on ${summary.deliveryChecked - summary.deliveryWithinTolerance} of ` +
      `${summary.deliveryChecked} trials. The transport is distorting the gesture; treat the ` +
      'detector numbers with suspicion until this is inside tolerance (§8.2).',
  );
}
notes.push(
  `An AUC of ${discriminator.gbt.auc.toFixed(3)} means separable to THIS feature set. ` +
    'It is not a statement about human-ness in general.',
);

const outDir = resolve(root, config.outDir);
mkdirSync(outDir, { recursive: true });
const html = renderReport({
  profile,
  adapterName: adapter.name,
  targetUrl: config.targetUrl,
  trials,
  summary,
  negativeControl: { trials: control, summary: controlSummary },
  discriminator,
  negativeControlDiscriminator,
  humanTraces,
  syntheticGestures,
  generatedAt: new Date().toISOString(),
  notes,
});
const reportPath = resolve(outDir, 'report.html');
writeFileSync(reportPath, html);
writeFileSync(
  resolve(outDir, 'trials.json'),
  JSON.stringify({ summary, controlSummary, trials, control }, null, 2),
);

console.log(`\nPIE      pass ${summary.pass}/${summary.total}   fail ${summary.fail}   undetermined ${summary.undetermined}`);
console.log(`Control  pass ${controlSummary.pass}/${controlSummary.total}   fail ${controlSummary.fail}`);
console.log(
  `Delivery within tolerance: ${summary.deliveryWithinTolerance}/${summary.deliveryChecked} ` +
    `(median peak-v error ${(summary.medianPeakVelocityError * 100).toFixed(1)}%, ` +
    `duration ${(summary.medianDurationError * 100).toFixed(1)}%)`,
);
console.log(`\nReport: ${reportPath}`);
