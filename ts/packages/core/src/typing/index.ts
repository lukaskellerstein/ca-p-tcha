/**
 * The keystroke half of the motor model (spec 03 §4.1).
 *
 * Separate from the pointer model on purpose: a keystroke has no path, so it
 * gets its own profile, fitter, generator and recorder rather than a fourth
 * member of `GestureKind`. What it shares is the seeded `Rng` and the rule that
 * every number in a profile is measured.
 */
export * from './profile.js';
export * from './generate.js';
export * from './fit.js';
export * from './recorder.js';
export * from './synthetic.js';
