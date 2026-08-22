/**
 * @pie/ui — chrome the apps share.
 *
 * Browser-side React, on the same side of the boundary as @pie/core: it must
 * never import @pie/lab, because everything here is bundled into a target page.
 *
 * It exists so shared UI has exactly one implementation. The challenge apps
 * deliberately share no *detector* code — that is what makes them independent
 * measurements — but a plot, a stats table, the seeded-instance plumbing and the
 * `window.__pie_target` bridge are not detectors, and two copies of them drift
 * (spec 03 §3.4).
 */
export { AgentPanel } from './AgentPanel.js';
export { GestureStats, type GestureStatsProps, type StatSample } from './GestureStats.js';
export { LinePlot, type LinePlotProps } from './LinePlot.js';
export {
  ChallengeShell,
  DetectorTable,
  VerdictLine,
  type DetectorRule,
} from './ChallengeShell.js';
export {
  DIFFICULTIES,
  hashSeed,
  resolveInstance,
  useChallengeInstance,
  type ChallengeInstance,
  type ChallengeInstanceState,
  type Difficulty,
} from './instance.js';
export { useTargetBridge, type TargetBridge, type TargetState } from './bridge.js';
export {
  drawBackdrop,
  drawClutter,
  drawObject,
  SCENE_KINDS,
  SCENE_LABEL,
  type DrawOptions,
  type SceneKind,
} from './scene.js';
