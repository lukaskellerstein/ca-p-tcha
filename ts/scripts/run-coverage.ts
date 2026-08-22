/**
 * The coverage run (spec 03 §6.1) — every family, both arms, model-free.
 *
 * WHAT THIS IS, AND IS NOT. It measures the *oracle* cells of the matrix: the
 * correct plan, delivered by PIE and by the straight-line control, against every
 * family's own detector. Perception is bypassed, so **nothing here is a solve
 * rate** and no number from it describes an agent. What it does establish is the
 * two things §8 makes the acceptance criteria:
 *
 *   - every family's negative control is flagged, so its row is not decoration;
 *   - the ceiling for each family — what happens when the answer is already
 *     known and only the delivery varies.
 *
 * The agent cells need `py/run_experiment.py` and a local VLM, and cost hours
 * per family (§6.2). This costs minutes and needs no model, which is exactly why
 * it should run before anyone pays for the other kind.
 *
 *   npm run coverage                 # N=30 per arm, every family
 *   PIE_TRIALS=10 npm run coverage   # a quicker screening pass
 *   PIE_FAMILIES=text,grid npm run coverage
 *   PIE_DIFFICULTY=hard npm run coverage
 *
 * Writes reports/coverage.json (gitignored) and prints the table. A number that
 * is going to be cited has to be lifted into a committed run record first —
 * `reports/` disappears (.claude/rules/07-results.md).
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { seedFrom, wilson } from '@pie/core';
import type { CalibratedProfile, TypingProfile } from '@pie/core';
import {
  ADAPTERS,
  createAdapter,
  DEGENERATE_ANSWER,
  runTrials,
  summarize,
  type TrialResult,
} from '@pie/lab';

const ROOT = resolve(import.meta.dirname, '../..');
const TRIALS = Number(process.env.PIE_TRIALS ?? 30);
const DIFFICULTY = process.env.PIE_DIFFICULTY ?? 'standard';
const FAMILIES = (process.env.PIE_FAMILIES ?? Object.keys(ADAPTERS).join(',')).split(',');
const VIEWPORT = { width: 1280, height: 1000 };

const profile: CalibratedProfile = JSON.parse(
  readFileSync(resolve(ROOT, 'data/profiles/ref-synthetic-0001.calibrated.json'), 'utf8'),
);
const typingPath = resolve(ROOT, 'data/profiles/ref-synthetic-typing-0001.json');
const typing: TypingProfile | undefined = existsSync(typingPath)
  ? JSON.parse(readFileSync(typingPath, 'utf8'))
  : undefined;

async function startServer(): Promise<{ proc: ChildProcess; baseUrl: string }> {
  const proc = spawn('npx', ['tsx', 'scripts/serve.ts'], {
    env: { ...process.env, PIE_PORT: '0', PIE_CONTROL: '0' },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const baseUrl = await new Promise<string>((res, rej) => {
    let buffered = '';
    const timer = setTimeout(() => rej(new Error('serve.ts never reported a port')), 60_000);
    proc.stdout?.on('data', (c: Buffer) => {
      buffered += c.toString();
      const m = buffered.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (!m) return;
      clearTimeout(timer);
      res(`http://localhost:${m[1]}`);
    });
  });
  for (;;) {
    try {
      if ((await fetch(`${baseUrl}/target`)).ok) return { proc, baseUrl };
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}

type Arm = { name: 'pie' | 'robotic-line'; control: boolean };
const ARMS: Arm[] = [
  { name: 'pie', control: false },
  { name: 'robotic-line', control: true },
];

function rate(k: number, n: number) {
  const w = wilson(k, n);
  return { k, n, p: n > 0 ? k / n : 0, lo: w.lo, hi: w.hi };
}

/** Per-feature medians across a cell's trials, for the record. */
function medianFeatures(results: readonly TrialResult[]): Record<string, number> {
  const byName = new Map<string, number[]>();
  for (const r of results) {
    for (const [k, v] of Object.entries(r.detector_features ?? {})) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        const xs = byName.get(k) ?? [];
        xs.push(v);
        byName.set(k, xs);
      }
    }
  }
  const out: Record<string, number> = {};
  for (const [k, xs] of byName) {
    xs.sort((a, b) => a - b);
    out[k] = Math.round(xs[Math.floor(xs.length / 2)] * 1e4) / 1e4;
  }
  return out;
}

const pct = (v: number) => `${(v * 100).toFixed(0)}%`;
const withCI = (r: ReturnType<typeof rate>) =>
  `${r.k}/${r.n} = ${pct(r.p).padStart(4)} [${pct(r.lo)}, ${pct(r.hi)}]`;

const { proc, baseUrl } = await startServer();
const browser = await chromium.launch({ headless: true });

console.log(
  `coverage: ${FAMILIES.length} families x ${ARMS.length} arms x ${TRIALS} trials, ` +
    `difficulty=${DIFFICULTY}, profile=${profile.metadata.profile_id} ` +
    `(${profile.metadata.source})\n`,
);

const rows: Record<string, unknown>[] = [];

for (const family of FAMILIES) {
  const row: Record<string, unknown> = {
    family,
    difficulty: DIFFICULTY,
    trials: TRIALS,
    measured_at: new Date().toISOString(),
  };
  for (const arm of ARMS) {
    // A fresh instance per trial: unlike the e2e wiring check, instance-to-
    // instance spread is part of what a rate over a family means.
    const results: TrialResult[] = [];
    for (let i = 0; i < TRIALS; i++) {
      const adapter = createAdapter(family, {
        baseUrl,
        difficulty: DIFFICULTY,
        seed: seedFrom(`instance-${family}`, i).slice(0, 12),
      });
      const [t] = await runTrials(browser, adapter, profile, {
        trials: 1,
        seed: seedFrom(`${arm.name}-${family}`, i),
        cdp: true,
        negativeControl: arm.control,
        typing,
        viewport: VIEWPORT,
      });
      results.push(t);
    }

    const errors = results.filter((r) => r.error).length;
    const answered = rate(results.filter((r) => r.answered === true).length, results.length);
    const flagged = rate(results.filter((r) => r.flagged === true).length, results.length);
    const s = summarize(results);
    row[arm.name] = {
      answered,
      answer_is_degenerate: DEGENERATE_ANSWER.has(family),
      flagged,
      errors,
      delivery_within_tolerance: s.deliveryChecked ? s.deliveryWithinTolerance / s.deliveryChecked : null,
      typing_within_tolerance: s.typingChecked ? s.typingWithinTolerance / s.typingChecked : null,
      median_score:
        results
          .map((r) => r.score)
          .filter((v): v is number => v !== null)
          .sort((a, b) => a - b)[Math.floor(results.length / 2)] ?? null,
      // The median of every feature the family's detector reported.
      //
      // Without it the JSON says a family was flagged and not WHY, and "which
      // feature gave it away" is the actionable half of this whole repo. It is
      // also the only way a later reader can check a claim like "the checkbox
      // flags on environment, not behaviour" against the run rather than
      // against the prose.
      median_features: medianFeatures(results),
    };
    // The detector that produced these numbers, in the row itself. A merged
    // file (below) can otherwise hold two rows for one family from either side
    // of a threshold change, with nothing to say which was which.
    row.detector_version = results.find((r) => r.detector_version)?.detector_version ?? null;

    // A family where answering is free gets its column labelled rather than
    // printed as a rate: 100% there includes the negative control, so it says
    // something about the family and nothing about what delivered it (§3.2).
    const answeredCol = DEGENERATE_ANSWER.has(family)
      ? 'answered  (degenerate — answering is free)     '
      : `answered ${withCI(answered)}`;
    console.log(
      `${family.padEnd(9)} ${arm.name.padEnd(13)} ${answeredCol}   ` +
        `flagged ${withCI(flagged)}${errors ? `   errors ${errors}` : ''}`,
    );
  }
  rows.push(row);
  console.log('');
}

await browser.close();
proc.kill();

mkdirSync(resolve(ROOT, 'reports'), { recursive: true });
const out = resolve(ROOT, 'reports/coverage.json');

/**
 * Merge with what is already there, replacing only the families measured now.
 *
 * `PIE_FAMILIES=grid npm run coverage` should re-measure grid, not delete the
 * other ten rows — re-running one family after fixing its detector is the
 * normal way this script gets used, and a write that silently truncated the
 * file would make the artefact less trustworthy than the terminal scrollback.
 */
let previous: { rows?: Record<string, unknown>[] } = {};
try {
  previous = JSON.parse(readFileSync(out, 'utf8'));
} catch {
  // No previous run, or an unreadable one. Either way this run is the file.
}
const measured = new Set(rows.map((r) => r.family));
const merged = [
  ...rows,
  ...(previous.rows ?? []).filter((r) => !measured.has(r.family as string)),
].sort((a, b) => String(a.family).localeCompare(String(b.family)));
writeFileSync(
  out,
  JSON.stringify(
    {
      generated_at: new Date().toISOString(),
      not_a_solve_rate: true,
      note:
        'Oracle plan, so perception is bypassed. These are delivery measurements against each ' +
        'family’s own detector, never agent solve rates (spec 03 §6.1).',
      profile: { id: profile.metadata.profile_id, source: profile.metadata.source },
      typing_profile: typing
        ? { id: typing.metadata.profile_id, source: typing.metadata.source }
        : null,
      difficulty: DIFFICULTY,
      trials: TRIALS,
      viewport: VIEWPORT,
      rows: merged,
    },
    null,
    2,
  ) + '\n',
);
console.log(`wrote ${out}`);

// The acceptance criterion, checked rather than eyeballed. Over the MERGED set,
// so a partial re-run cannot report "all clear" about families it never ran.
const void_ = merged.filter((r) => {
  const control = r['robotic-line'] as { flagged: { k: number; n: number } };
  return control.flagged.k < control.flagged.n;
});
if (void_.length > 0) {
  console.log(
    `\nVOID: the negative control was not flagged on every trial for ` +
      `${void_.map((r) => r.family).join(', ')}. Those rows are decoration until it is ` +
      `(spec 01 §8.5, spec 03 §8).`,
  );
  process.exitCode = 1;
} else {
  console.log('\nEvery family flagged its negative control on every trial.');
}
