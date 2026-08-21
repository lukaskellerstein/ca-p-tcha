/**
 * Render the Experiment 02 report from committed run records (spec 02 §8).
 *
 *   npm run exp02:report                 # every run record in reports/exp02/
 *   PIE_EXP02_RUNS=slider npm run exp02:report   # only runs whose id matches
 *
 * Reads `reports/exp02/trials-*.json` (written by `py/run_experiment.py`) and
 * the gesture traces beside them, and writes `reports/exp02/report.html`. It
 * needs no browser, no model and no target: everything it reports already
 * happened.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Sample } from '@pie/core';
import { seedFrom, synthesizeHumanTrace, trimToMovement } from '@pie/core';
import {
  type DiscriminatorResult,
  type Exp02Run,
  featureVector,
  renderExp02Report,
  runDiscriminator,
} from '@pie/lab';

const root = resolve(import.meta.dirname, '../..');
const runsDir = resolve(root, 'reports/exp02');
const filter = process.env.PIE_EXP02_RUNS;

if (!existsSync(runsDir)) {
  console.error(`No run records at ${runsDir}. Run py/run_experiment.py first.`);
  process.exit(1);
}

const runFiles = readdirSync(runsDir)
  .filter((f) => f.startsWith('trials-') && f.endsWith('.json'))
  .sort();

const runs: Exp02Run[] = [];
const legacy: string[] = [];
for (const file of runFiles) {
  const run = JSON.parse(readFileSync(resolve(runsDir, file), 'utf8')) as Exp02Run;
  if (filter && !(run.run_id ?? file).includes(filter)) continue;
  if (!Array.isArray(run.trials)) continue;
  // Records written before the detector separated "flagged" from "answered
  // wrong" measured a DIFFERENT quantity under the same name: their flag rate
  // counts every failed verdict, including perception failures. Pooling them
  // with current records would silently mix two definitions into one rate, so
  // they are excluded and counted out loud rather than dropped in silence.
  if (!run.run_id) {
    legacy.push(file);
    continue;
  }
  runs.push(run);
}

if (runs.length === 0) {
  console.error(`No run records matched${filter ? ` filter "${filter}"` : ''} in ${runsDir}.`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Discriminator: the motion these runs actually delivered, against a held-out
// human population (§7.1). PIE-arm gestures only — scoring the robotic control
// as if it were the measurement is how a negative control gets laundered into a
// result.
// ---------------------------------------------------------------------------

type TraceLine = { run_id: string; arm: string; kind: string; delivered: Sample[] };

function tracesFor(run: Exp02Run): TraceLine[] {
  if (!run.run_id) return [];
  const file = resolve(runsDir, 'traces', `${run.run_id}.jsonl`);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as TraceLine);
}

const pieTraces = runs
  .filter((r) => r.arm === 'pie')
  .flatMap(tracesFor)
  .filter((t) => t.arm === 'pie' && t.delivered.length >= 8);

let discriminator: DiscriminatorResult | null = null;
let traceNote: string | undefined;
let overlaySamples: { human: Sample[][]; agent: Sample[][] } | undefined;
const FOLDS = 5;

if (pieTraces.length >= FOLDS) {
  // Match the human class to the agent's GEOMETRY, gesture by gesture.
  //
  // Without this the classifier separates "how far the pointer travelled" and
  // reports a near-perfect AUC that says nothing: the agent's chords are fixed
  // by the challenge (a ~600 px slider drag, a ~500 px hop between tiles) while
  // the stand-in human population drags 180-340 px. `path_length_px` alone then
  // scores a solo AUC of 1.000 — a fact about the layout, dressed up as a
  // behavioural tell. Experiment 01's lab matches chords for the same reason.
  const HUMAN_PER_AGENT = 8;
  const human: number[][] = [];
  const agent: number[][] = [];
  // Kept as samples too, so the report can draw the two populations (§8).
  const humanSamples: Sample[][] = [];
  const agentSamples: Sample[][] = [];

  for (const [i, trace] of pieTraces.entries()) {
    const moved = trimToMovement(trace.delivered);
    if (moved.length < 8) continue;
    agent.push(featureVector(moved));
    agentSamples.push(moved);

    const first = moved[0];
    const last = moved[moved.length - 1];
    const chord = Math.hypot(last.x - first.x, last.y - first.y);
    const angle = Math.atan2(last.y - first.y, last.x - first.x);
    for (let k = 0; k < HUMAN_PER_AGENT; k++) {
      const twin = synthesizeHumanTrace(seedFrom(`heldout-human/${i}`, k), {
        chordPx: [chord, chord],
        angleRad: [angle, angle],
      });
      const twinMoved = trimToMovement(twin.samples);
      human.push(featureVector(twinMoved));
      humanSamples.push(twinMoved);
    }
  }

  discriminator = runDiscriminator(human, agent, { folds: FOLDS });
  overlaySamples = { human: humanSamples, agent: agentSamples };
  traceNote =
    `Agent-delivered class: ${agent.length} gestures actually delivered to the page during ` +
    `these runs. Human class: ${human.length} stand-in traces, ${HUMAN_PER_AGENT} synthesized ` +
    'per agent gesture at the SAME chord length and direction, so the classifier can only ' +
    'separate how the pointer moved and not how far it had to go.';
} else {
  traceNote = `Only ${pieTraces.length} PIE-delivered gestures captured; ${FOLDS}-fold CV needs at least ${FOLDS}.`;
  console.log(`  (skipping discriminator: ${traceNote})`);
}

const notes: string[] = [];
if (legacy.length > 0) {
  notes.push(
    `${legacy.length} earlier run record(s) were excluded: they predate the detector reporting ` +
      '<code>flagged</code> separately from a wrong answer, so their flag rate counts ' +
      'perception failures as flags. Two definitions in one rate is worse than a smaller N.',
  );
}

const html = renderExp02Report({
  runs,
  generatedAt: new Date().toISOString(),
  discriminator,
  traceNote,
  overlay: overlaySamples,
  notes,
});

mkdirSync(runsDir, { recursive: true });
const out = resolve(runsDir, 'report.html');
writeFileSync(out, html);

const trials = runs.reduce((a, r) => a + r.trials.length, 0);
console.log(
  `Runs      ${runs.length} (${trials} trials)${legacy.length ? `, ${legacy.length} legacy record(s) excluded` : ''}`,
);
if (discriminator) {
  console.log(
    `AUC       GBT ${discriminator.gbt.auc.toFixed(3)} +/- ${discriminator.gbt.aucSd.toFixed(3)}` +
      `   logistic ${discriminator.logistic.auc.toFixed(3)}`,
  );
  for (const f of discriminator.importances.slice(0, 5)) {
    console.log(`            ${f.feature.padEnd(24)} solo AUC ${f.soloAuc.toFixed(3)}`);
  }
}
console.log(`Report:   ${out}`);
