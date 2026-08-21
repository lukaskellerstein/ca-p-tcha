/**
 * Configuration (PIE §0).
 *
 * The lab's target URL comes from config and DEFAULTS TO LOCALHOST. No
 * third-party endpoint is hardcoded anywhere in this repository. PIE is an
 * adversarial harness for a detector you own; pointing it at someone else's
 * service is your decision to make, and your authorisation to hold.
 *
 * The port behind that default lives in `ports.ts` and is re-exported here, so
 * the lab, the MCP server and `scripts/serve.ts` cannot drift apart about where
 * the target is.
 */

import { DEFAULT_TARGET_URL } from './ports.js';

export { DEFAULT_PORT, DEFAULT_TARGET_URL } from './ports.js';

export type PieConfig = {
  targetUrl: string;
  headless: boolean;
  /**
   * Dispatch through a raw CDP session with an explicit `timestamp` on every
   * event, rather than `page.mouse`. ON BY DEFAULT, because it is measurably
   * required: §8.2 offers it as the fallback "if CDP latency proves too noisy",
   * and on this machine it does. Over 14 trials against the local slider,
   *
   *   page.mouse   10/14 within tolerance, peak-velocity error p50 1.4%,
   *                p90 21.4%, worst 30.8%
   *   raw CDP      14/14 within tolerance, peak-velocity error p50 0.1%,
   *                worst 0.6%
   *
   * The page stamps `event.timeStamp` when the message arrives, so without an
   * explicit timestamp the delivered gesture carries the scheduler's jitter and
   * the experiment measures Playwright. Set PIE_CDP=0 to compare for yourself.
   */
  cdp: boolean;
  trials: number;
  outDir: string;
  /** Which registered adapter to run against. See ADAPTERS in adapter.ts. */
  target: string;
};

export function loadConfig(overrides: Partial<PieConfig> = {}): PieConfig {
  const env = process.env;
  const url = env.PIE_TARGET_URL ?? DEFAULT_TARGET_URL;

  if (!/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(url)) {
    // Not a hard error — you may legitimately own a staging host — but it should
    // never happen silently.
    console.warn(
      `[PIE] Target URL "${url}" is not localhost. PIE must only be pointed at systems you own ` +
        'or are explicitly authorised to test (§0).',
    );
  }

  return {
    targetUrl: url,
    headless: env.PIE_HEADLESS !== '0',
    cdp: env.PIE_CDP !== '0',
    trials: Number(env.PIE_TRIALS ?? 30),
    target: env.PIE_TARGET ?? 'slider',
    outDir: env.PIE_OUT_DIR ?? 'reports',
    ...overrides,
  };
}
