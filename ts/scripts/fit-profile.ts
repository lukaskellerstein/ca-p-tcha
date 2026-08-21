/**
 * Fit a KinematicProfile from captured traces (PIE §5.2).
 *
 *   npm run serve            # then drag at /capture and export
 *   cp ~/Downloads/capture-*.traces.json data/raw/
 *   npm run fit
 *
 * Reads every `*.traces.json` under data/raw/, fits one profile, validates it
 * against the JSON Schema and writes it to data/profiles/.
 */

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fitProfileWithReport } from '@pie/lab';
import { assertValidProfile } from '@pie/lab';
import type { RawTrace } from '@pie/core';

const root = resolve(import.meta.dirname, '../..'); // ts/scripts -> repo root (data/, reports/ live there)
const rawDir = resolve(root, 'data/raw');
const profileDir = resolve(root, 'data/profiles');
mkdirSync(profileDir, { recursive: true });

const files = readdirSync(rawDir).filter((f) => f.endsWith('.traces.json'));
if (files.length === 0) {
  console.error(
    `No *.traces.json in data/raw/.\n` +
      `  Run "npm run serve", capture at least 20 drags at /capture, export, and drop the\n` +
      `  file into data/raw/. (It stays there: captured motion is biometric data, §0.)`,
  );
  process.exit(1);
}

const traces: RawTrace[] = [];
for (const f of files) {
  const parsed = JSON.parse(readFileSync(resolve(rawDir, f), 'utf8'));
  const batch: RawTrace[] = Array.isArray(parsed) ? parsed : [parsed];
  traces.push(...batch);
  console.log(`  ${f}: ${batch.length} traces`);
}

const gesture = process.argv[2] ?? traces[0]?.meta.gesture;
const selected = traces.filter((t) => t.meta.gesture === gesture);
console.log(`Fitting ${selected.length} "${gesture}" traces...`);

const { profile, warnings } = fitProfileWithReport(selected, { source: 'capture' });
for (const w of warnings) console.warn(`  ! ${w}`);
assertValidProfile(profile);

const out = resolve(profileDir, `${profile.metadata.profile_id}.json`);
writeFileSync(out, JSON.stringify(profile, null, 2) + '\n');

console.log(`\nWrote ${out}`);
console.log(
  `  duration ${profile.timing.duration_ms.mu.toFixed(0)} +/- ${profile.timing.duration_ms.sigma.toFixed(0)} ms\n` +
    `  peak velocity ${profile.timing.peak_velocity_px_s.mu.toFixed(0)} px/s\n` +
    `  time to peak ${profile.timing.time_to_peak_frac.mu.toFixed(3)}\n` +
    `  median chord ${profile.metadata.capture.median_chord_px.toFixed(0)} px\n` +
    `  median sample interval ${profile.metadata.capture.median_sample_interval_ms.toFixed(1)} ms` +
    (profile.metadata.capture.median_sample_interval_ms >= 12
      ? '   <-- looks frame-limited; are coalesced events being read? (§5.4)'
      : ''),
);
console.log(`\nNext: npm run calibrate ${profile.metadata.profile_id}`);
