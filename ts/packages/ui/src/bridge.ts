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

import type { Telemetry } from '@pie/core';
import { useEffect, useMemo, useState } from 'react';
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
  /**
   * What the page observed on this attempt, in the family's own shape
   * (spec 04 §4.2).
   *
   * `null` before an attempt has resolved. The harness persists it per trial so
   * that a flagged trial can be re-scored against a later detector version
   * without re-running the browser, and so that spec 04 Phase 2's parity test
   * has a corpus to replay — the check that moving scoring to the server moved
   * no number.
   */
  getTelemetry(): Telemetry | null;
  reset(): void;
  ready: boolean;
  version: string;
  instance: ChallengeInstance;
  /**
   * Who decided (spec 04 §7).
   *
   * An owned detector's flag rate and a third party's are different kinds of
   * number — one is "our feature set fired", the other is "a system we did not
   * write said no" — and a table that pools them has destroyed the distinction
   * the whole experiment was built to make. Defaults to `client`, which is what
   * every spec 03 family still is.
   */
  verdictSource: 'client' | 'server' | 'thirdparty-local' | 'vendor';
  /**
   * True while a server verdict is in flight (spec 04 §4).
   *
   * The harness must wait for this to clear before reading. Without it the
   * runner's fixed 120 ms pause is a guess about network timing, and a trial
   * that read too early would record `undetermined` — a silent data loss that
   * looks exactly like a challenge that never resolved.
   */
  pending: boolean;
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
  /** What the page observed, for the harness to persist (spec 04 §4.2). */
  telemetry?: Telemetry | null;
  /** Who decided. Defaults to `client` — what every spec 03 family is. */
  verdictSource?: TargetBridge['verdictSource'];
  /**
   * Send the telemetry to `/api/challenge/verify` and publish the server's
   * verdict instead of the page's own (spec 04 §4).
   *
   * This is what moves the decision to where a deployed CAPTCHA puts it, and it
   * is where the *calibrated* cut is applied — the page has no threshold of its
   * own any more. Opt-in per family so the migration is visible in a diff
   * rather than happening to eleven pages at once.
   */
  verifyOnServer?: boolean;
}): void {
  const {
    state,
    reset,
    version,
    instance,
    telemetry = null,
    verdictSource = 'client',
    verifyOnServer = false,
  } = args;

  const [server, setServer] = useState<{
    flagged: boolean | null;
    flaggedLegacy: boolean | null;
  } | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!verifyOnServer) return;
    if (!telemetry) {
      setServer(null);
      return;
    }
    let alive = true;
    setPending(true);
    fetch('/api/challenge/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(telemetry),
    })
      .then((r) => r.json())
      .then((j) => {
        if (alive)
          setServer({ flagged: j.flagged ?? null, flaggedLegacy: j.flaggedLegacy ?? null });
      })
      .catch(() => {
        // A verdict we could not obtain is NOT a pass. Leaving it null keeps
        // the page `undetermined`, which the harness records as such.
        if (alive) setServer(null);
      })
      .finally(() => {
        if (alive) setPending(false);
      });
    return () => {
      alive = false;
    };
  }, [verifyOnServer, telemetry]);

  // The server's verdict replaces the page's, and `solved` / `verdict` are
  // recomputed from it using spec 03 §3.2's convention.
  // Memoised: without it this is a fresh object on every render, so the publish
  // effect below re-runs every render and republishes the whole bridge.
  const effective: TargetState = useMemo(() => {
    if (verifyOnServer && server?.flagged !== null && server?.flagged !== undefined) {
      return {
        ...state,
        flagged: server.flagged,
        solved: state.answered && !server.flagged,
        verdict: !state.answered ? 'fail' : server.flagged ? 'fail' : 'pass',
      } satisfies TargetState;
    }
    // Verification asked for but not yet returned: `undetermined`, never a pass.
    if (verifyOnServer && telemetry) return { ...state, verdict: 'undetermined' } as TargetState;
    return state;
  }, [state, server, verifyOnServer, telemetry]);

  useEffect(() => {
    (window as WindowWithTarget).__pie_target = {
      getState: () => ({ ...effective, reached: effective.answered }),
      getTelemetry: () => telemetry,
      reset,
      ready: true,
      version,
      instance,
      verdictSource: verifyOnServer ? 'server' : verdictSource,
      pending,
    };
  }, [effective, reset, version, instance, telemetry, verdictSource, verifyOnServer, pending]);
}
