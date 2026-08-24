/**
 * @pie/lab — the Node-only half of PIE.
 *
 * Schema validation (ajv), the target adapter, trial runner, discriminator,
 * report renderer and the browser driver (Playwright). None of this belongs in
 * an app bundle, which is exactly why it is a separate package: importing it
 * from `apps/` is a resolution error rather than a runtime surprise.
 */

/**
 * The fitter itself moved to @pie/core so the browser apps can run it, but it is
 * re-exported here because `npm run fit` and every existing caller reach it
 * through this package. Re-exporting rather than relocating the callers keeps
 * one import path for "fit a profile" — and keeps `fit.spec.ts` a genuine test
 * of the path production code uses.
 */
export {
  estimateDrift,
  type FitOptions,
  type FitReport,
  fitProfile,
  fitProfileWithReport,
  fitTrace,
  MIN_TRACES,
  RECOMMENDED_TRACES,
  type TraceFit,
} from '@pie/core';
export * from './adapter.js';
export * from './arms.js';
export * from './baselines.js';
export * from './browser.js';
export * from './config.js';
export * from './control.js';
export * from './coverage-report.js';
export * from './discriminator.js';
export * from './driver.js';
export * from './exp02.js';
export * from './html.js';
export * from './operating-points.js';
export * from './report.js';
export * from './runner.js';
export * from './schema.js';
export * from './thirdparty.js';
export * from './vendor.js';
