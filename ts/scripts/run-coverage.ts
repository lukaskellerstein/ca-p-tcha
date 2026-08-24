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

import { type ChildProcess, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CalibratedProfile, DetectorScore, Telemetry, TypingProfile } from '@pie/core';
import { seedFrom, wilson } from '@pie/core';
import {
  ADAPTERS,
  createAdapter,
  DEGENERATE_ANSWER,
  DEGENERATE_FLAG,
  flaggedAt,
  LEGACY_CUT,
  loadOperatingPoint,
  renderCoveragePage,
  runTrials,
  summarize,
  type TrialResult,
} from '@pie/lab';
import { chromium } from 'playwright';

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

/** Cached per family — the file is small but the loop is 11 x 2 x N. */
const opCache = new Map<string, Awaited<ReturnType<typeof loadOperatingPoint>>>();
async function operatingPointFor(family: string) {
  if (!opCache.has(family)) {
    const det = await detectorOf(family);
    opCache.set(family, det ? loadOperatingPoint(ROOT, family, det.DETECTOR_VERSION) : null);
  }
  return opCache.get(family) ?? null;
}

type OwnedDetector = { DETECTOR_VERSION: string; score(t: Telemetry): DetectorScore };
const detCache = new Map<string, OwnedDetector | null>();

/**
 * A family's own detector, or `null` for a third-party target (spec 04 §5).
 *
 * Null is the normal case for `/cap`: it is somebody else's CAPTCHA, so there
 * is no detector of ours to import and no operating point of ours to apply. It
 * renders uncalibrated rather than crashing the run — which is what it used to
 * do, taking the whole 12-family matrix down at the last row after the other
 * eleven had already been measured.
 */
async function detectorOf(family: string): Promise<OwnedDetector | null> {
  if (!detCache.has(family)) {
    const path = resolve(ROOT, `ts/apps/target-${family}/src/detector.ts`);
    detCache.set(family, existsSync(path) ? ((await import(path)) as OwnedDetector) : null);
  }
  return detCache.get(family) ?? null;
}

const rows: Record<string, unknown>[] = [];

// Raw observations, so gitignored like every other raw artefact (spec 04 §0).
// Timestamped rather than overwritten: two coverage runs either side of a
// detector change are two corpora, and pooling them would silently mix the
// telemetry of two different instruments.
const RUN_ID = new Date().toISOString().replace(/[:.]/g, '-');
mkdirSync(resolve(ROOT, 'reports/telemetry'), { recursive: true });
const telemetryOut = resolve(ROOT, `reports/telemetry/coverage-${RUN_ID}.jsonl`);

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
      // The telemetry corpus (spec 04 §4.2). One line per trial, appended as
      // the run goes rather than held in memory: a run that dies at family
      // eight should still leave the seven behind it re-scorable, and this is
      // the only source Phase 2's parity test can replay.
      if (t.telemetry) {
        appendFileSync(
          telemetryOut,
          JSON.stringify({
            family,
            arm: arm.name,
            difficulty: DIFFICULTY,
            trial: i,
            seed: t.seed,
            detector_version: t.detector_version,
            answered: t.answered,
            flagged: t.flagged,
            score: t.score,
            telemetry: t.telemetry,
          }) + '\n',
        );
      }
    }

    const errors = results.filter((r) => r.error).length;
    const answered = rate(results.filter((r) => r.answered === true).length, results.length);
    const flagged = rate(results.filter((r) => r.flagged === true).length, results.length);

    // The same trials re-judged at the family's *calibrated* cut (spec 04 §3).
    //
    // Reported beside the page's own verdict rather than instead of it: the
    // legacy column is what Experiment 03 published and it stays readable, and
    // the difference between the two columns is the measurement this whole
    // experiment exists to produce. `null` when the family has no operating
    // point yet — rendered uncalibrated, never silently scored at some other
    // family's threshold.
    let calibrated: ReturnType<typeof rate> | null = null;
    let calibratedUnjudged = 0;
    // The SAME trials judged at the pre-spec-04 threshold of 0.5 (spec 04 §3.6).
    //
    // Recomputed here rather than read from the page, because since spec 04 §4
    // the page publishes the *calibrated* verdict — so `flagged` above is no
    // longer the legacy number, and without this the two columns would be
    // identical and Experiment 03's matrix would become unreproducible.
    let legacy: ReturnType<typeof rate> | null = null;
    const op = await operatingPointFor(family);
    const cut = op?.rungs[DIFFICULTY]?.cut_at_fpr[op.primary_fpr.toFixed(2)] ?? null;
    const det = await detectorOf(family);
    if (det) {
      let lhits = 0;
      let ljudged = 0;
      for (const t of results) {
        if (!t.telemetry) continue;
        const f = flaggedAt(det.score(t.telemetry), LEGACY_CUT);
        if (f === null) continue;
        ljudged++;
        if (f) lhits++;
      }
      legacy = rate(lhits, ljudged);
    }
    if (op && cut !== null && det) {
      let hits = 0;
      let judged = 0;
      for (const t of results) {
        if (!t.telemetry) {
          calibratedUnjudged++;
          continue;
        }
        const f = flaggedAt(det.score(t.telemetry), cut);
        if (f === null) calibratedUnjudged++;
        else {
          judged++;
          if (f) hits++;
        }
      }
      calibrated = rate(hits, judged);
    }

    // The cost column (spec 04 §5.2).
    //
    // Proof-of-work has no human signal, so `flagged` is degenerate and a rate
    // would say nothing. What IS real is what the client had to spend — PoW's
    // defence was never behavioural, it is economic, and economics are
    // measurable. Wall-clock only: CPU-seconds are not reachable from the page,
    // which the spec asked for and this does not deliver.
    const costs = results
      .map((t) => (t.telemetry?.payload as { solveMs?: number } | undefined)?.solveMs)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
      .sort((a, b) => a - b);
    const costMs = costs.length ? costs[Math.floor(costs.length / 2)] : null;

    const s = summarize(results);
    row[arm.name] = {
      answered,
      answer_is_degenerate: DEGENERATE_ANSWER.has(family),
      flagged,
      flagged_legacy: legacy,
      // Third-party targets have no detector of ours, so neither void check
      // means anything for them: GoCaptcha decides, and it judges only the
      // answer (spec 04 §5).
      has_owned_detector: det !== null,
      flag_is_degenerate: DEGENERATE_FLAG.has(family),
      cost_ms: costMs,
      flagged_calibrated: calibrated,
      calibrated_unjudged: calibratedUnjudged,
      errors,
      delivery_within_tolerance: s.deliveryChecked
        ? s.deliveryWithinTolerance / s.deliveryChecked
        : null,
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
    const flagCol = DEGENERATE_FLAG.has(family)
      ? 'flagged   (degenerate — no human signal to detect)'
      : `flagged ${withCI(flagged)}`;
    const answeredCol = DEGENERATE_ANSWER.has(family)
      ? 'answered  (degenerate — answering is free)     '
      : `answered ${withCI(answered)}`;
    console.log(
      `${family.padEnd(9)} ${arm.name.padEnd(13)} ${answeredCol}   ` +
        flagCol +
        (DEGENERATE_FLAG.has(family)
          ? costMs === null
            ? ''
            : `   cost ${Math.round(costMs)} ms/solve`
          : `   legacy@0.5 ${legacy ? withCI(legacy) : '—'}` +
            `   cal@${op?.primary_fpr ?? '?'} ${calibrated ? withCI(calibrated) : 'uncalibrated'}`) +
        `${errors ? `   errors ${errors}` : ''}`,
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

// ...and a human-readable rendering beside it. The console table scrolls away
// and the JSON is for machines; the comparison this experiment exists to make
// needs something you can actually look at (spec 04 §8.2).
const htmlOut = resolve(ROOT, 'reports/coverage.html');
writeFileSync(
  htmlOut,
  renderCoveragePage({
    generated_at: new Date().toISOString(),
    difficulty: DIFFICULTY,
    trials: TRIALS,
    profile: { id: profile.metadata.profile_id, source: profile.metadata.source },
    rows: merged as never,
  }),
);
console.log(`wrote ${htmlOut}`);

// The acceptance criterion, checked rather than eyeballed. Over the MERGED set,
// so a partial re-run cannot report "all clear" about families it never ran.
const void_ = merged.filter((r) => {
  // A family whose flag is degenerate is exempt: on proof-of-work the control
  // escaping is the expected result, not a broken detector (spec 04 §5.2).
  if (DEGENERATE_FLAG.has(r.family as string)) return false;
  const control = r['robotic-line'] as {
    flagged_legacy: { k: number; n: number } | null;
    has_owned_detector?: boolean;
  };
  // Third-party families are judged by somebody else, on the answer alone.
  if (control.has_owned_detector === false) return false;
  // Measured at the LEGACY cut, deliberately. Since spec 04 §4 the page
  // publishes the calibrated verdict, so reading its flag here would make this
  // check a duplicate of the calibrated one below and silently retire the
  // Experiment 03 acceptance criterion (spec 01 §8.5).
  const c = control?.flagged_legacy;
  return !!c && typeof c.k === 'number' && c.k < c.n;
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

// The same criterion at the CALIBRATED cut, which is the one that counts
// (spec 04 §3.5).
//
// A family that only ever caught the straight-line control because 0.5 happened
// to be paranoid relative to its own reference has not earned any of its other
// numbers. Recalibration is what makes that visible, and the honest response is
// a void row — never widening the cut until it passes again, which would delete
// the only thing that would have caught the regression.
const voidCal = merged.filter((r) => {
  if (DEGENERATE_FLAG.has(r.family as string)) return false;
  if ((r['robotic-line'] as { has_owned_detector?: boolean }).has_owned_detector === false) {
    return false;
  }
  const c = (r['robotic-line'] as { flagged_calibrated?: { k: number; n: number } | null })
    ?.flagged_calibrated;
  return !!c && typeof c.k === 'number' && c.k < c.n;
});
if (voidCal.length > 0) {
  console.log(
    `VOID at the calibrated cut: the negative control escaped on ` +
      voidCal
        .map((r) => {
          const c = (r['robotic-line'] as { flagged_calibrated: { k: number; n: number } })
            .flagged_calibrated;
          return `${r.family} (${c.k}/${c.n})`;
        })
        .join(', ') +
      `.\nThose detectors caught the robot only because 0.5 was paranoid for them, not ` +
      `because their features separate anything (spec 04 §3.5).`,
  );
  process.exitCode = 1;
}
