/**
 * @pie/lab — the Node-only half of PIE.
 *
 * Profile fitting and schema validation (filesystem + ajv), the target adapter,
 * trial runner, discriminator, report renderer and the browser driver
 * (Playwright). None of this belongs in an app bundle, which is exactly why it
 * is a separate package: importing it from `apps/` is a resolution error rather
 * than a runtime surprise.
 */
export * from './config.js';
export * from './fit.js';
export * from './schema.js';
export * from './baselines.js';
export * from './adapter.js';
export * from './discriminator.js';
export * from './runner.js';
export * from './report.js';
export * from './exp02.js';
export * from './html.js';
export * from './driver.js';
