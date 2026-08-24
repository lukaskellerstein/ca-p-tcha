/**
 * Reading a calibrated operating point, and applying it (spec 04 §3.4).
 *
 * One implementation, shared by `scripts/run-coverage.ts` and — when spec 04
 * Phase 2 moves the verdict server-side — by the verify endpoint. That is the
 * whole point of the file: a cut that is applied in two places is two cuts, and
 * the first time they disagree every rate measured through either becomes
 * unattributable.
 *
 * Nothing here has a default. A missing operating point is an error, not a
 * fallback to 0.5, because a detector whose features changed and whose cut did
 * not is scoring a new space at an old threshold — the failure spec 04 §1
 * exists to remove.
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DetectorScore } from '@pie/core';

export type OperatingPoint = {
  family: string;
  detector_version: string;
  challenge_version: string;
  reference: {
    arm: string;
    profile_id: string;
    typing_profile_id: string | null;
    /** `synthetic-fixture` until real per-family capture exists. NOT a human. */
    source: string;
    generator: string;
  };
  primary_fpr: number;
  rungs: Record<
    string,
    {
      n: number;
      n_requested: number;
      lost: { errors: number; no_telemetry: number; null_score: number };
      /**
       * The false-positive rate the family's decisive facts impose before any
       * threshold applies (spec 04 §3.3 step 2). A budget below this cannot be
       * met by moving the cut, and the corresponding entry is null.
       */
      fpr_floor: number;
      /**
       * True when every reference trial scored the same value, so no threshold
       * can separate anything (spec 04 §3.5). `/checkbox` does this: its
       * headline score is max(behaviour, environment) and the environment half
       * is a constant in an automated browser, which the stand-in shares.
       */
      degenerate_reference?: boolean;
      cut_at_fpr: Record<string, number | null>;
      reference_score_p50: number | null;
      reference_score_max: number | null;
    }
  >;
};

/**
 * The threshold every detector used before spec 04 measured one.
 *
 * It survives for exactly one purpose: **keeping Experiment 03's numbers
 * readable** (spec 04 §3.6). Every published flag rate in this repository was
 * produced at 0.5, and a recalibration that silently made those
 * unreproducible would be a worse outcome than the confound it fixes — so the
 * server reports the verdict at this cut alongside the calibrated one, and the
 * report renders both.
 *
 * It is NOT a fallback. A family with no operating point is rendered
 * uncalibrated; it is never quietly scored here instead (§3.4).
 */
export const LEGACY_CUT = 0.5;

export function operatingPointPath(root: string, family: string, detectorVersion: string): string {
  return resolve(root, `data/operating-points/${family}.${detectorVersion}.json`);
}

/**
 * Load a family's operating point, or `null` when none has been calibrated.
 *
 * Null rather than a thrown error so a caller can *report* the gap — a row
 * whose cut is missing is rendered uncalibrated rather than silently scored at
 * some other family's threshold.
 */
export function loadOperatingPoint(
  root: string,
  family: string,
  detectorVersion: string,
): OperatingPoint | null {
  const path = operatingPointPath(root, family, detectorVersion);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8')) as OperatingPoint;
}

/**
 * Would this attempt be flagged at the given cut?
 *
 * `decisive` flags regardless of the composite — four detectors (audio, oddone,
 * quiz, text) carry conditions that are not a matter of degree, and an answer
 * that existed before the audio finished playing is one of them. A caller that
 * compared only `score >= cut` would silently drop them.
 *
 * Returns `null` when the attempt carried too little to judge: "the detector
 * was silent" and "the detector cleared it" are different results, and
 * collapsing them invents a pass.
 */
export function flaggedAt(r: DetectorScore, cut: number | null): boolean | null {
  if (r.decisive.length > 0) return true;
  if (cut === null || r.score === null) return null;
  return r.score >= cut;
}
