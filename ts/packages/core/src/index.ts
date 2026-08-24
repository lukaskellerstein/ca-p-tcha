/**
 * @pie/core — the isomorphic half of PIE.
 *
 * Runs unchanged in Node and in a browser bundle: the kinematic analyser, the
 * seeded PRNG, the generative engine, the injectable page recorder and the plot
 * layout maths. Nothing here imports `node:*`, Playwright or a schema
 * validator; that is what makes the React apps able to depend on it.
 *
 * Anything that needs the filesystem, a browser driver or ajv lives in
 * @pie/lab, which is deliberately not importable from an app.
 */

export * from './capture/index.js';
export * from './engine/index.js';
export * from './fit/index.js';
export * from './kinematics/index.js';
export * from './plot/index.js';
export * from './signals.js';
export * from './telemetry.js';
export * from './types.js';
export * from './typing/index.js';
