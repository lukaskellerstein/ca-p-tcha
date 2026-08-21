/**
 * How much capture is enough (PIE §5.2).
 *
 * Lives in @pie/core rather than next to the fitter because the capture app
 * needs to tell a person when to stop dragging, and the fitter needs to refuse
 * to fit — one number, two consumers, on opposite sides of the browser/Node
 * boundary.
 */

/** Below this, sigma is mostly sampling error and the fitter throws. */
export const MIN_TRACES = 20;

/** Below this the fitter warns: usable, but the sigma estimates are noisy. */
export const RECOMMENDED_TRACES = 50;
