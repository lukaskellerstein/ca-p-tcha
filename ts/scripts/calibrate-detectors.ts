/**
 * Place every family's detector on a common, measured operating point
 * (spec 04 §3, `npm run calibrate:detectors`).
 *
 * Experiment 03's flag column was 0/30 on nine of eleven families and 30/30 on
 * the other two, with no intermediate value anywhere — which is not what eleven
 * independent detectors look like when their threshold sits near a decision
 * boundary. Every one of them ended in the same line:
 *
 *     export const REJECT_AT = 0.5;
 *
 * Eleven different weighted sums over eleven different feature spaces, all cut
 * at the same number. The per-rule discipline was real — each rule sits near the
 * 2nd percentile of the stand-in's traffic — but five rules at 2% FPR each do
 * not compose into a known overall false-positive rate, and 0.5 on their
 * weighted sum is an arbitrary point on a composite nobody had measured.
 *
 * This script measures it. It scores a reference population through each
 * family's own `score()` and writes the cut that realises a stated
 * false-positive rate, so a flag rate stops meaning "fraction above 0.5 on a
 * private scale" and starts meaning "at a 5% reference false-positive rate,
 * this family catches the arm X% of the time" — comparable across families for
 * the first time.
 *
 * IT IS A STAND-IN, NOT A HUMAN. The reference profiles are
 * `metadata.source = "synthetic-fixture"`, so a cut at 5% FPR is 5% of *the
 * fixture's* traffic. Every emitted file says so, and every figure derived from
 * one must too (.claude/rules/13-research-ethics.md).
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CalibratedProfile, DetectorScore, Telemetry, TypingProfile } from '@pie/core';
import { ADAPTERS, createAdapter, runTrials, type TrialResult } from '@pie/lab';
import { chromium } from 'playwright';

const ROOT = resolve(import.meta.dirname, '../..');

/** The false-positive budgets every family is calibrated at (spec 04 §3.3). */
const FPR_TARGETS = [0.01, 0.05, 0.1] as const;

/**
 * The primary. 5% is chosen before the runs, not after, and the other two are
 * rendered as a sensitivity strip — reported, never selected from.
 */
const PRIMARY_FPR = 0.05;

const N = Number(process.env.PIE_CAL_N ?? 200);
const RUNGS = (process.env.PIE_CAL_RUNGS ?? 'standard').split(',').filter(Boolean);
const FAMILIES = (process.env.PIE_FAMILIES ?? Object.keys(ADAPTERS).join(',')).split(',');
const VIEWPORT = { width: 1280, height: 1000 };

/**
 * The arm that generates the reference population — and the one thing about
 * this script that must never be made configurable.
 *
 * Calibrating a cut on a population the engine under test produced makes that
 * engine unflaggable *by construction*: the threshold is placed so as to accept
 * exactly the thing being measured, and the resulting 0% flag rate is
 * arithmetic, not a finding (spec 04 §3.2).
 */
const REFERENCE_ARM = 'stand-in' as const;

const profile = JSON.parse(
  readFileSync(resolve(ROOT, 'data/profiles/ref-synthetic-0001.calibrated.json'), 'utf8'),
) as CalibratedProfile;
const typingPath = resolve(ROOT, 'data/profiles/ref-synthetic-typing-0001.json');
const typing = existsSync(typingPath)
  ? (JSON.parse(readFileSync(typingPath, 'utf8')) as TypingProfile)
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
      res(m[0]);
    });
  });
  return { proc, baseUrl };
}

/**
 * The smallest cut whose realised false-positive rate does not exceed `budget`.
 *
 * Deliberately the conservative side of the empirical quantile rather than an
 * interpolation between order statistics: with N = 200 the difference is one
 * sample, and a rule that is stated exactly is worth more than a rule that is
 * optimal (spec 04 §3.3 step 4).
 */
export function cutAtFpr(ref: readonly number[], budget: number): number | null {
  if (ref.length === 0 || budget < 0) return null;
  const sorted = [...ref].sort((a, b) => a - b);
  const above = sorted[sorted.length - 1] + 1e-9;
  const candidates = [...new Set(sorted), above];
  for (const c of candidates) {
    const flagged = sorted.filter((r) => r >= c).length;
    if (flagged / sorted.length <= budget) return c;
  }
  return above;
}

/** Load a family's own detector module. One detector per family, still. */
async function detectorOf(family: string): Promise<{
  DETECTOR_VERSION: string;
  CHALLENGE_VERSION: string;
  score(t: Telemetry): DetectorScore;
}> {
  return import(resolve(ROOT, `ts/apps/target-${family}/src/detector.ts`));
}

const { proc, baseUrl } = await startServer();
const browser = await chromium.launch({ headless: true });
const outDir = resolve(ROOT, 'data/operating-points');
mkdirSync(outDir, { recursive: true });

console.log(
  `calibrate: ${FAMILIES.length} families x ${RUNGS.length} rungs x ${N} trials, ` +
    `arm=${REFERENCE_ARM}, profile=${profile.metadata.profile_id} (${profile.metadata.source})\n`,
);

let voided = 0;

for (const family of FAMILIES) {
  const det = await detectorOf(family);
  const rungs: Record<string, unknown> = {};

  for (const rung of RUNGS) {
    const scores: number[] = [];
    let decisive = 0;
    const landing: number[] = [];
    // Why a reference trial contributed nothing, kept apart. An unexplained
    // hole in the population the threshold is derived from is a measurement
    // problem, not a rounding detail: "the trial crashed", "the page published
    // no telemetry" and "the detector had too little to score" are three
    // different faults and only the last is benign.
    const lost = { errors: 0, no_telemetry: 0, null_score: 0 };

    for (let i = 0; i < N; i++) {
      const adapter = createAdapter(family, {
        baseUrl,
        difficulty: rung,
        seed: `${(0xca11 + i).toString(16)}`,
      });
      const [t]: TrialResult[] = await runTrials(browser, adapter, profile, {
        trials: 1,
        seed: (0xbee0 + i).toString(16).padStart(8, '0'),
        cdp: true,
        arm: REFERENCE_ARM,
        typing,
        viewport: VIEWPORT,
      });
      if (t.error) lost.errors++;
      if (!t.telemetry) {
        lost.no_telemetry++;
        continue;
      }
      const r = det.score(t.telemetry);
      if (r.decisive.length > 0) decisive++;
      if (r.score === null) lost.null_score++;
      else scores.push(r.score);
      if (typeof r.features.final_error_px === 'number') landing.push(r.features.final_error_px);
    }

    const n = scores.length + decisive;
    // Step 2, the one that gets skipped: a decisive fact that ever fires on the
    // reference population puts a floor under the FPR that no threshold can
    // lower. Computing the cut as if the score were the only path to a flag
    // produces a file that claims 5% and delivers more.
    const floor = n > 0 ? decisive / Math.max(1, scores.length + decisive) : 0;

    const cuts: Record<string, number | null> = {};
    for (const target of FPR_TARGETS) {
      cuts[target.toFixed(2)] = floor > target ? null : cutAtFpr(scores, target - floor);
    }

    // A reference population with no spread cannot produce a threshold.
    //
    // Found by running it: `/checkbox` scores a constant 0.791044776119403 on
    // every one of 200 reference trials, because its headline score is
    // max(behaviour, environment) and the environment half is a FIXED value in
    // an automated browser — `navigator.webdriver`, a headless user-agent, no
    // plugins. The stand-in arm is delivered through the same headless
    // Chromium as the arm under test, so it inherits that runtime exactly.
    //
    // This is spec 04 §3.2's circularity on an axis the spec did not
    // anticipate: §3.2 requires the reference to come from a different
    // *generator*, and says nothing about the *runtime*. A reference that
    // shares `navigator.webdriver` with the thing being measured cannot
    // calibrate a detector that reads `navigator.webdriver`. The fix is a real
    // browser for the reference population, which this repo does not have —
    // so the honest output is a void row, not a cut (§3.5).
    // ...but a constant at ZERO is the opposite case, and voiding it would be
    // wrong. `/honeypot`'s reference also has no spread — every stand-in trial
    // scores exactly 0, because the traps are conditions a person simply does
    // not trigger. The cut then lands just above zero and means "anything at
    // all flags", which is a strict and perfectly meaningful threshold.
    //
    // What makes `/checkbox` useless is that its constant is 0.791: the
    // reference is carrying a penalty the detector cannot distinguish from the
    // thing being measured, so the cut lands above it and the detector goes
    // inert. So the test is not "is there spread" but "is the reference pinned
    // at a non-zero value".
    const spread = scores.length > 1 ? Math.max(...scores) - Math.min(...scores) : 0;
    const degenerate = scores.length > 1 && spread < 1e-9 && Math.abs(scores[0]) > 1e-9;
    const landingDegenerate =
      landing.length > 0 && landing.filter((e) => Math.abs(e) < 1e-9).length / landing.length > 0.5;
    if (landingDegenerate) {
      throw new Error(
        `${family}/${rung}: the reference population's landing error is degenerate ` +
          `(${landing.filter((e) => Math.abs(e) < 1e-9).length}/${landing.length} exactly zero). ` +
          'That is a snapped endpoint, and a cut placed against it is calibrated ' +
          'against a robot (spec 04 §3.2).',
      );
    }

    if (degenerate) {
      voided++;
      for (const target of FPR_TARGETS) cuts[target.toFixed(2)] = null;
      console.log(
        `${family.padEnd(9)} ${rung.padEnd(9)} VOID — the reference population has no spread ` +
          `(every trial scored ${scores[0].toFixed(6)}). A detector whose reference and whose ` +
          `target score identically has no discriminative power to calibrate.`,
      );
    } else if (floor > PRIMARY_FPR) {
      voided++;
      console.log(
        `${family.padEnd(9)} ${rung.padEnd(9)} VOID — decisive facts fire on ` +
          `${(floor * 100).toFixed(1)}% of the reference, above the ${PRIMARY_FPR * 100}% budget`,
      );
    } else {
      const cut = cuts[PRIMARY_FPR.toFixed(2)];
      const missing = lost.errors + lost.no_telemetry + lost.null_score;
      console.log(
        `${family.padEnd(9)} ${rung.padEnd(9)} cut@${PRIMARY_FPR} = ` +
          `${cut === null ? 'none' : cut.toFixed(4)}   floor ${(floor * 100).toFixed(1)}%   ` +
          `scored ${scores.length}/${N}` +
          (missing
            ? `   lost ${missing} (err ${lost.errors}, no-telemetry ${lost.no_telemetry}, ` +
              `null-score ${lost.null_score})`
            : ''),
      );
    }

    rungs[rung] = {
      n: scores.length + decisive,
      n_requested: N,
      lost,
      fpr_floor: floor,
      degenerate_reference: degenerate,
      cut_at_fpr: cuts,
      reference_score_p50: scores.length
        ? [...scores].sort((a, b) => a - b)[scores.length >> 1]
        : null,
      reference_score_max: scores.length ? Math.max(...scores) : null,
    };
  }

  const file = resolve(outDir, `${family}.${det.DETECTOR_VERSION}.json`);
  writeFileSync(
    file,
    JSON.stringify(
      {
        family,
        detector_version: det.DETECTOR_VERSION,
        challenge_version: det.CHALLENGE_VERSION,
        reference: {
          arm: REFERENCE_ARM,
          profile_id: profile.metadata.profile_id,
          typing_profile_id: typing?.metadata.profile_id ?? null,
          // NOT a human. Every figure derived from this cut says so.
          source: profile.metadata.source,
          generator: 'core/capture/synthetic-human.ts + core/typing/synthetic.ts',
        },
        primary_fpr: PRIMARY_FPR,
        rungs,
        generated_by: 'scripts/calibrate-detectors.ts',
      },
      null,
      2,
    ) + '\n',
  );
}

await browser.close();
proc.kill();

console.log(
  `\nwrote ${FAMILIES.length} operating points to data/operating-points/` +
    (voided ? `\n${voided} rung(s) VOID — see spec 04 §3.5` : ''),
);
