/**
 * JSON Schema validation for profiles (PIE §5.4).
 *
 * The fitter's output validates against `schema/kinematic-profile.schema.json`
 * in CI. The schema is the contract between the capture phase and everything
 * downstream, so it is checked at every boundary: after fitting, after
 * calibration, and on load.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import Ajv, { type ErrorObject, type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import type { CalibratedProfile, KinematicProfile } from '../types.js';

const here = dirname(fileURLToPath(import.meta.url));
export const SCHEMA_PATH = resolve(here, '../../schema/kinematic-profile.schema.json');

let cached: ValidateFunction | null = null;

function validator(): ValidateFunction {
  if (cached) return cached;
  const schema = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8'));
  const ajv = new Ajv({ allErrors: true, strict: false });
  addFormats(ajv);
  cached = ajv.compile(schema);
  return cached;
}

export type ValidationResult = { valid: boolean; errors: string[] };

export function validateProfile(profile: unknown): ValidationResult {
  const v = validator();
  const valid = v(profile) as boolean;
  return { valid, errors: valid ? [] : formatErrors(v.errors ?? []) };
}

export function assertValidProfile<T extends KinematicProfile | CalibratedProfile>(profile: T): T {
  const r = validateProfile(profile);
  if (!r.valid) {
    throw new Error(`Profile fails schema validation:\n  ${r.errors.join('\n  ')}`);
  }
  return profile;
}

function formatErrors(errors: ErrorObject[]): string[] {
  return errors.map((e) => `${e.instancePath || '/'} ${e.message ?? ''}`.trim());
}
