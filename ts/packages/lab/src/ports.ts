/**
 * Every port this repository owns, in one place.
 *
 * They sit in a block of their own rather than on 3000 and 9334, because those
 * are the ports every other tool on a dev machine wants too. A collision here
 * is not a build error you see once — it is an EADDRINUSE partway through a
 * run, or worse, a second process quietly holding the endpoint an experiment
 * thought it was driving. The block is contiguous so it is memorable, and it
 * stays below the ephemeral range (49152+) so the OS cannot transiently take
 * one out from under a long-lived server.
 *
 * Zero imports, on purpose. `scripts/serve.ts` is a plain static file server
 * that both e2e suites spawn per run, and it should not pull Playwright and ajv
 * in through `@pie/lab`'s index just to read an integer — hence the
 * `@pie/lab/ports` subpath export. The vite dev ports cannot be read from here
 * at all: they are CLI arguments in each app's package.json.
 *
 * The block grew with spec 03, which added nine challenge apps. It is now
 * **4700-4719**, still contiguous and still below the ephemeral range:
 *
 *   4700        the one origin every app is served from
 *   4701-4704   vite dev servers: slider, tiles, capture studio, profile explorer
 *   4708        a spare browser, for a run that needs a second viewport
 *   4709        the shared CDP browser
 *   4710-4718   vite dev servers for the spec 03 families, in the order they are
 *               listed in scripts/serve.ts: text, grid, oddone, puzzle, rotate,
 *               checkbox, audio, honeypot, quiz
 *
 *   4730-4739   vite dev servers for the spec 04 apps, in the order they are
 *               listed in scripts/serve.ts: cap
 *
 * Spec 04 §5.5 grew the block to **4700-4739** for the third-party targets. It
 * is still contiguous and still below the ephemeral range.
 *
 * Nothing listens on a dev port during a measured run: those are `npm run dev:*`
 * only, and the lab always talks to 4700.
 */

/** The one origin all four apps are served from — `npm run serve`. */
export const DEFAULT_PORT = 4700;

/**
 * The shared CDP browser both MCP servers attach to — `npm run browser`
 * (spec 02 §3). 4708 is the free neighbour for a second browser when one run
 * needs a different viewport.
 */
export const DEFAULT_CDP_PORT = 4709;

/**
 * The lab's target, and the PIE MCP server's.
 *
 * Localhost by design, not by accident: no third-party endpoint is hardcoded
 * anywhere in this repository, and a non-local target is a per-run decision
 * made through `PIE_TARGET_URL` (§0).
 */
export const DEFAULT_TARGET_URL = `http://localhost:${DEFAULT_PORT}`;

/** Where `connectOverCDP` and Playwright MCP look unless `PIE_CDP_ENDPOINT` says otherwise. */
export const DEFAULT_CDP_ENDPOINT = `http://localhost:${DEFAULT_CDP_PORT}`;
