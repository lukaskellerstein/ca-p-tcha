/**
 * @pie/ui — chrome the apps share.
 *
 * Browser-side React, on the same side of the boundary as @pie/core: it must
 * never import @pie/lab, because everything here is bundled into a target page.
 *
 * It exists so shared UI has exactly one implementation. The two challenge apps
 * deliberately share no *detector* code — that is what makes them two
 * independent measurements — but a plot and a stats table are not detectors, and
 * two copies of them drift.
 */
export { AgentPanel } from './AgentPanel.js';
export { GestureStats, type GestureStatsProps, type StatSample } from './GestureStats.js';
export { LinePlot, type LinePlotProps } from './LinePlot.js';
