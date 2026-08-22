/**
 * `window.__pie_target` — the whole adapter surface (spec 03 §3.1).
 *
 * One implementation, because the bridge is a *contract* rather than a feature:
 * a page that publishes `answered` under a slightly different meaning, or
 * forgets `instance`, does not fail loudly — it produces a run record that is
 * quietly missing the field a rate is keyed on. Eleven hand-written effects is
 * eleven chances for that.
 *
 * The three-way split is the repo's central rule, so it is stated in the types
 * rather than in a comment on each page:
 *
 *   answered   the right answer, however it was produced
 *   flagged    the behaviour looked automated, whatever the answer was
 *   solved     the challenge's own bottom line, usually answered && !flagged
 */

import { useEffect } from 'react';
import type { ChallengeInstance } from './instance.js';

export type TargetState = {
  verdict: 'pass' | 'fail' | 'undetermined';
  score: number | null;
  features: Record<string, number> | null;
  solved: boolean;
  answered: boolean;
  flagged: boolean;
};

export type TargetBridge = {
  getState(): TargetState & { reached?: boolean };
  reset(): void;
  ready: boolean;
  version: string;
  instance: ChallengeInstance;
};

/**
 * Deliberately NOT a `declare global`.
 *
 * `@pie/lab` already declares `window.__pie_target`, and it is the reader — two
 * ambient declarations of one property must be textually identical types or the
 * whole program stops compiling, which makes every future change to the bridge
 * a two-file edit with a compile error as the reminder. One declaration, on the
 * side that consumes it; this side writes through a cast.
 */
type WindowWithTarget = Window & { __pie_target?: TargetBridge };

/**
 * Publish the bridge for as long as this component is mounted.
 *
 * `getState` closes over the current render's state, so the effect re-runs on
 * every state change rather than reading through a ref. That is the cheap
 * correct thing here: the alternative is a stale verdict being handed to the
 * harness, which shows up as a trial that "did not resolve" for no visible
 * reason.
 */
export function useTargetBridge(args: {
  state: TargetState;
  reset: () => void;
  version: string;
  instance: ChallengeInstance;
}): void {
  const { state, reset, version, instance } = args;
  useEffect(() => {
    (window as WindowWithTarget).__pie_target = {
      getState: () => ({ ...state, reached: state.answered }),
      reset,
      ready: true,
      version,
      instance,
    };
  }, [state, reset, version, instance]);
}
