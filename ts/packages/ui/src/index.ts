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
export { type TargetBridge, type TargetState, useTargetBridge } from './bridge.js';
export {
  ChallengeShell,
  type DetectorRule,
  DetectorTable,
  VerdictLine,
} from './ChallengeShell.js';
export { GestureStats, type GestureStatsProps, type StatSample } from './GestureStats.js';
export { type GoCaptchaData, type GoCaptchaPhase, useGoCaptcha } from './gocaptcha.js';
export {
  type ChallengeInstance,
  type ChallengeInstanceState,
  DIFFICULTIES,
  type Difficulty,
  hashSeed,
  resolveInstance,
  useChallengeInstance,
} from './instance.js';
export { LinePlot, type LinePlotProps } from './LinePlot.js';
export {
  type DrawOptions,
  drawBackdrop,
  drawClutter,
  drawObject,
  SCENE_KINDS,
  SCENE_LABEL,
  type SceneKind,
} from './scene.js';
export { VendorChallenge, type VendorConfig } from './VendorChallenge.js';
