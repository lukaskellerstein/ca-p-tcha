/**
 * Serves the built apps on one origin (PIE §0, §8.1).
 *
 *   /            index of the apps
 *   /target/     the slider challenge the lab shoots at (§8.1)
 *   /tiles/      the click-the-tiles challenge — a second target shape
 *   /capture/    the capture studio (§5.1)
 *   /explorer/   the profile explorer
 *
 * One origin, because `LocalSliderAdapter` defaults to
 * `http://localhost:4700/target` and the lab should not need to know that the
 * apps are three separate Vite builds. For hot-reload development use each
 * app's own dev server instead (`npm run dev:target`, etc.).
 *
 * `PIE_PORT=0` binds whatever port is free and prints it — how the e2e suites
 * get a server without pinning a number that something else could be holding.
 *
 * Localhost only, and it serves nothing outside the apps' dist directories.
 */

import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, resolve } from 'node:path';
import { CHALLENGE_SIGNALS } from '@pie/core/signals';
// Type-only, so it is erased: this file still starts without loading Playwright.
import type { CdpBrowserStatus } from '@pie/lab/browser';
import { DEFAULT_CDP_PORT, DEFAULT_PORT } from '@pie/lab/ports';

/**
 * The delivery arms offered to a challenge page, and what to call them on a
 * button. The ids match `py/tools.py` and `@pie/lab`'s `ARMS`; they are spelled
 * out here rather than imported so this file keeps its zero-dependency start-up.
 */
const ARM_LABELS = [
  { id: 'pie', label: 'PIE — human motion', blurb: 'a fresh draw from the fitted profile' },
  {
    id: 'robotic-line',
    label: 'PIE — straight line',
    blurb: 'constant velocity, the negative control — this one must be flagged',
  },
  {
    id: 'robotic-pw',
    label: 'Playwright — native',
    blurb: "the driver's own input, with no motion model at all",
  },
] as const;

const ROOT = resolve(import.meta.dirname, '..');
const PORT = Number(process.env.PIE_PORT ?? DEFAULT_PORT);
const HOST = '127.0.0.1';

/**
 * The two kinds of app, kept visually apart because they are different things.
 *
 * A *challenge* is a thing being measured: it carries its own detector and is
 * what an agent is pointed at. An *instrument* measures — it records human
 * motion or inspects a fitted profile, and no agent ever visits one. Listing all
 * four in one flat column invited exactly the confusion this split removes.
 */
/**
 * Since spec 03 the challenges are grouped by the *signal* they test rather
 * than listed flat. Eleven undifferentiated links is a worse index than none,
 * and the grouping is the argument the survey makes: a family is chosen by what
 * it measures, not by what it looks like.
 */
type AppGroup =
  | 'perception'
  | 'motor'
  | 'telemetry'
  | 'reasoning'
  | 'thirdparty'
  | 'vendor'
  | 'instrument';

/** URL prefix -> built app directory. */
const APPS: {
  prefix: string;
  dir: string;
  name: string;
  blurb: string;
  group: AppGroup;
  /**
   * The family key, matching `instance.family` and `ADAPTERS`.
   *
   * Present so the index can say what each challenge actually judges. Absent
   * for the instruments, which judge nothing.
   */
  family?: string;
}[] = [
  // --- perception: can the challenge be read at all? ---
  {
    prefix: '/text',
    family: 'text',
    dir: resolve(ROOT, 'apps/target-text/dist'),
    name: 'Distorted text',
    blurb: 'Read the warped glyphs and type them — the reCAPTCHA v1 family (spec 03 §5.1)',
    group: 'perception',
  },
  {
    prefix: '/grid',
    family: 'grid',
    dir: resolve(ROOT, 'apps/target-grid/dist'),
    name: 'Image grid',
    blurb: 'Select every tile with the named thing — the reCAPTCHA v2 / hCaptcha family (§5.2)',
    group: 'perception',
  },
  {
    prefix: '/audio',
    family: 'audio',
    dir: resolve(ROOT, 'apps/target-audio/dist'),
    name: 'Audio digits',
    blurb: 'Listen and type — the accessibility fallback. A floor until an ASR tool exists (§5.7)',
    group: 'perception',
  },
  // --- motor: can the pointer be moved like a hand? ---
  {
    prefix: '/target',
    family: 'slider',
    dir: resolve(ROOT, 'apps/target-slider/dist'),
    name: 'Slider',
    blurb: 'One drag. The original target, and the detector you own (spec 01 §8.1)',
    group: 'motor',
  },
  {
    prefix: '/tiles',
    family: 'tiles',
    dir: resolve(ROOT, 'apps/target-tiles/dist'),
    name: 'Tiles',
    blurb: 'A sequence of clicks rather than one drag (spec 01 §8.1)',
    group: 'motor',
  },
  {
    prefix: '/puzzle',
    family: 'puzzle',
    dir: resolve(ROOT, 'apps/target-puzzle/dist'),
    name: 'Puzzle piece',
    blurb:
      'Drag the piece into the notch — GeeTest / AWS WAF. Landing too exactly is the tell (§5.4)',
    group: 'motor',
  },
  {
    prefix: '/rotate',
    family: 'rotate',
    dir: resolve(ROOT, 'apps/target-rotate/dist'),
    name: 'Rotation dial',
    blurb:
      'Turn the scene upright — the only arc gesture, and the test of the constrained path (§5.5)',
    group: 'motor',
  },
  // --- telemetry: no task at all, everything is in the flag ---
  {
    prefix: '/checkbox',
    family: 'checkbox',
    dir: resolve(ROOT, 'apps/target-checkbox/dist'),
    name: 'Behavioural checkbox',
    blurb: 'One click. Behaviour and environment scored separately, never averaged (§5.6)',
    group: 'telemetry',
  },
  {
    prefix: '/honeypot',
    family: 'honeypot',
    dir: resolve(ROOT, 'apps/target-honeypot/dist'),
    name: 'Honeypot form',
    blurb:
      'A hidden field, a time trap and an order trap — aimed at the previous generation (§5.8)',
    group: 'telemetry',
  },
  // --- reasoning ---
  {
    prefix: '/oddone',
    family: 'oddone',
    dir: resolve(ROOT, 'apps/target-oddone/dist'),
    name: 'Object reasoning',
    blurb: 'Click the one that satisfies the relation — Arkose / FunCaptcha (§5.3)',
    group: 'reasoning',
  },
  {
    prefix: '/quiz',
    family: 'quiz',
    dir: resolve(ROOT, 'apps/target-quiz/dist'),
    name: 'Logic question',
    blurb: 'The positive control: when the challenge is language, the agent wins for free (§5.9)',
    group: 'reasoning',
  },
  // --- third party: a challenge we did NOT write (spec 04 §5) ---
  {
    prefix: '/cap',
    family: 'cap',
    dir: resolve(ROOT, 'apps/target-cap/dist'),
    name: 'Cap (third party)',
    blurb:
      'Proof-of-work by Cap 0.1.57 (Apache-2.0), self-hosted, zero egress. Answering is free — the measurement is the cost (spec 04 §5.2)',
    group: 'thirdparty',
  },
  {
    prefix: '/gc-slide',
    family: 'gc-slide',
    dir: resolve(ROOT, 'apps/target-gc-slide/dist'),
    name: 'GoCaptcha slide (third party)',
    blurb:
      'A slide challenge we did not write — GoCaptcha 1.0.5, self-hosted. The external anchor for /puzzle, whose own detector went void on calibration (spec 04 §5)',
    group: 'thirdparty',
  },
  {
    prefix: '/gc-rotate',
    dir: resolve(ROOT, 'apps/target-gc-rotate/dist'),
    family: 'gc-rotate',
    name: 'GoCaptcha rotate (third party)',
    blurb:
      'Rotate the piece upright — GoCaptcha 1.0.5. The counterpart to /rotate, and it compares one integer angle (spec 04 §5)',
    group: 'thirdparty',
  },
  {
    prefix: '/gc-click',
    dir: resolve(ROOT, 'apps/target-gc-click/dist'),
    family: 'gc-click',
    name: 'GoCaptcha click (third party)',
    blurb:
      'Click the things in order — GoCaptcha 1.0.5. The counterpart to /grid, and it checks a box per dot and nothing else (spec 04 §5)',
    group: 'thirdparty',
  },
  {
    prefix: '/gc-drag',
    dir: resolve(ROOT, 'apps/target-gc-drag/dist'),
    family: 'gc-drag',
    name: 'GoCaptcha drag (third party)',
    blurb:
      'Drop the piece on the target — GoCaptcha 1.0.5. Completes their four modes, which share one detector (spec 04 §5.3)',
    group: 'thirdparty',
  },
  {
    prefix: '/recaptcha2',
    dir: resolve(ROOT, 'apps/target-recaptcha2/dist'),
    family: 'recaptcha2',
    name: 'reCAPTCHA v2 (vendor, disabled)',
    blurb:
      'Vendor-hosted, and one of the only CAPTCHAs here that judges behaviour. Ships disabled — no key, no script, no request (spec 04 §6)',
    group: 'vendor',
  },
  {
    prefix: '/recaptcha3',
    dir: resolve(ROOT, 'apps/target-recaptcha3/dist'),
    family: 'recaptcha3',
    name: 'reCAPTCHA v3 (vendor, disabled)',
    blurb:
      'Vendor-hosted, and one of the only CAPTCHAs here that judges behaviour. Ships disabled — no key, no script, no request (spec 04 §6)',
    group: 'vendor',
  },
  {
    prefix: '/hcaptcha',
    dir: resolve(ROOT, 'apps/target-hcaptcha/dist'),
    family: 'hcaptcha',
    name: 'hCaptcha (vendor, disabled)',
    blurb:
      'Vendor-hosted, and one of the only CAPTCHAs here that judges behaviour. Ships disabled — no key, no script, no request (spec 04 §6)',
    group: 'vendor',
  },
  {
    prefix: '/turnstile',
    dir: resolve(ROOT, 'apps/target-turnstile/dist'),
    family: 'turnstile',
    name: 'Turnstile (vendor, disabled)',
    blurb:
      'Vendor-hosted, and one of the only CAPTCHAs here that judges behaviour. Ships disabled — no key, no script, no request (spec 04 §6)',
    group: 'vendor',
  },
  // --- instruments ---
  {
    prefix: '/capture',
    dir: resolve(ROOT, 'apps/capture-studio/dist'),
    name: 'Capture studio',
    blurb: 'Record your own motion — drag, click, and typing (spec 01 §5.1, spec 03 §4.1)',
    group: 'instrument',
  },
  {
    prefix: '/explorer',
    dir: resolve(ROOT, 'apps/profile-explorer/dist'),
    name: 'Profile explorer',
    blurb: 'Fit a capture, move theta, watch the round-trip residuals',
    group: 'instrument',
  },
];

const GROUPS: { group: AppGroup; title: string; blurb: string }[] = [
  {
    group: 'perception',
    title: 'Perception',
    blurb:
      'Can the challenge be read at all? The defence, if there is one, is in the image or the audio.',
  },
  {
    group: 'motor',
    title: 'Motor',
    blurb:
      'The answer is easy; producing it like a hand is the test. This is the half PIE can move.',
  },
  {
    group: 'telemetry',
    title: 'Telemetry &amp; environment',
    blurb: 'No task at all — answering is free, so everything these families know is in the flag.',
  },
  {
    group: 'reasoning',
    title: 'Reasoning',
    blurb: 'The answer is a relation or an inference rather than a label.',
  },
  {
    group: 'thirdparty',
    title: 'Third party',
    blurb:
      'CAPTCHAs we did not write, self-hosted with zero egress. The external anchor: without one there is no way to tell a family that does not separate an agent from a detector we wrote badly (spec 04 §1).',
  },
  {
    group: 'vendor',
    title: 'Vendor-hosted &mdash; disabled',
    blurb:
      'The only CAPTCHAs in this survey that judge <strong>behaviour</strong>: every self-hostable one measured here judges the answer or the CPU cost. They send traffic to a third party, so they ship disabled and need a written authorisation naming the vendor before any run (spec 04 §6).',
  },
  {
    group: 'instrument',
    title: 'Recording &amp; analysis',
    blurb: 'The instruments. These measure; nothing here is a target.',
  },
];

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

function indexPage(built: boolean[]): string {
  const sections = GROUPS.map(({ group, title, blurb }) => {
    const rows = APPS.map((a, i) => ({ a, i }))
      .filter(({ a }) => a.group === group)
      .map(({ a, i }) => {
        // What this challenge's verdict actually rests on. The distinction is
        // invisible from the outside — /puzzle and /gc-slide look like the
        // same challenge and judge completely different things — so it goes
        // on the link rather than into a doc nobody opens (spec 04 §5).
        const sig = a.family ? CHALLENGE_SIGNALS[a.family] : undefined;
        const badge = sig
          ? `<small class="sig ${sig.signals.includes('behaviour') ? 'beh' : 'tech'}">${
              sig.signals.includes('behaviour') ? 'behavioural' : 'not behavioural'
            } · ${sig.signals.join(' + ')}${
              sig.origin === 'third-party' ? ' · third party' : ''
            }</small>`
          : '';
        return `<a href="${a.prefix}/"><strong>${a.name}</strong><small>${a.blurb}</small>${badge}${
          built[i]
            ? ''
            : '<small class="warn">not built — run <code>npm run build:apps</code></small>'
        }</a>`;
      })
      .join('');
    return `<h2>${title}</h2><p class="lede"><small>${blurb}</small></p>${rows}`;
  }).join('');

  return `<!doctype html>
<meta charset="utf-8"><title>PIE</title>
<style>
  body{font:15px/1.6 ui-sans-serif,system-ui,sans-serif;max-width:44rem;margin:60px auto;padding:0 20px;color-scheme:light dark}
  h2{font-size:13px;text-transform:uppercase;letter-spacing:.08em;color:#8a8a8a;margin:32px 0 0}
  p.lede{margin:2px 0 10px}
  a{display:block;padding:14px 16px;border:1px solid #8884;border-radius:10px;margin:10px 0;text-decoration:none;color:inherit}
  small.sig{display:inline-block;margin-top:6px;padding:2px 8px;border-radius:999px;font-size:12px;border:1px solid #8886}
  small.sig.beh{color:#2f7d55;border-color:#2f7d5566}
  small.sig.tech{color:#a3760a;border-color:#a3760a66}
  a:hover{border-color:#888a}
  small{color:#8a8a8a;display:block;margin-top:2px}
  small.warn{color:#c2410c}
  code{font-family:ui-monospace,Menlo,monospace;font-size:12px}
</style>
<h1>PIE — Parametric Imitation Engine</h1>
${sections}
<p><small>Adversarial harness for a detector you own. Target URL defaults to <code>localhost</code>; nothing else is hardcoded anywhere (§0).</small></p>`;
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether the on-demand run endpoint is live.
 *
 * On by default so `npm run serve` gives you working buttons, and switched off
 * by anything that spawns this server as part of a *measured* run — the lab and
 * both e2e suites. A challenge page under measurement should be the challenge
 * and nothing else; the buttons only render when the probe below answers, so
 * with this off the target is byte-for-byte the page an agent meets.
 */
const CONTROL_ENABLED = process.env.PIE_CONTROL !== '0';

/**
 * The repository root. `ROOT` above is `ts/`, and `data/` is its sibling.
 *
 * Worth its own name rather than an inline `..`: the operating points are read
 * from here, and a path that silently resolves one level off produces "no
 * calibrated cut" for every family, which looks exactly like "not calibrated
 * yet" (spec 04 §3.4).
 */
const REPO_ROOT = resolve(ROOT, '..');

/** The GoCaptcha service's slot in this repo's port block (spec 04 §5.5). */
const GOCAPTCHA_PORT = Number(process.env.PIE_GOCAPTCHA_PORT ?? 4720);

/**
 * Whether the challenge publishes its own feature vector (spec 04 §4.2).
 *
 * On for local development, the explorer and `GestureStats`; **off for a
 * measured run**, so the target the agent perceives is the plain challenge and
 * not one handing back `{ order_disorder: 0.0, … }`. Mirrors `PIE_CONTROL`, and
 * the run record states which it was.
 */
const EXPOSE_FEATURES = process.env.PIE_EXPOSE_FEATURES !== '0';

/**
 * `--with-cdp` also starts a Chromium the run buttons can drive in place.
 *
 *   npm run serve -- --with-cdp
 *
 * Without it the server is exactly the static file server it always was.
 *
 * The flag decides what happens at start-up and nothing more: pressing `b` in
 * this terminal opens or reopens that browser at any time, so losing the window
 * — or forgetting the flag — no longer costs a restart.
 */
const WITH_CDP = process.argv.includes('--with-cdp');

/**
 * The DevTools endpoint the run handler attaches to.
 *
 * Derived from the SAME port `--with-cdp` launches on, rather than from the
 * default. When those two disagree — `PIE_CDP_PORT=4708` and a handler
 * connecting to 4709 — nothing errors: the handler simply fails to find the
 * calling tab and opens one of its own, so the button appears to do nothing
 * while a run happens in a window you cannot see. Silent degradation, and the
 * hardest kind to notice.
 *
 * `127.0.0.1` rather than `localhost` for the same reason, one layer down:
 * `localhost` can resolve to `::1`, Chromium binds the loopback IPv4 address,
 * and asking the wrong stack is another way to end up driving a browser that is
 * not the one on screen (`@pie/lab/browser`).
 */
const CDP_PORT = Number(process.env.PIE_CDP_PORT ?? DEFAULT_CDP_PORT);
const CDP_ENDPOINT = process.env.PIE_CDP_ENDPOINT ?? `http://127.0.0.1:${CDP_PORT}`;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': MIME['.json'],
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readBody(req: IncomingMessage, limit = 8192): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error('request body too large');
    chunks.push(chunk as Buffer);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/**
 * Issued tokens, and whether each has been spent (spec 04 §4.2).
 *
 * One token per verdict, single use. This is what siteverify does and it costs
 * a map: without it the endpoint is a verdict oracle a solver could poll until
 * it liked the answer, which is the property the server-side move is supposed
 * to buy.
 *
 * In memory on purpose. A token is meaningful for the life of one challenge
 * instance; persisting it would outlive the thing it describes.
 */
const issuedTokens = new Map<string, { family: string; flagged: boolean; spent: boolean }>();

/**
 * Score one attempt server-side (spec 04 §4).
 *
 * A real CAPTCHA is two-sided: the widget collects, a server decides, and the
 * relying party verifies a token out of band. Ours decided in the page and
 * published its own feature vector on `window`, which is three problems — the
 * verdict is forgeable, the target hands the agent its own feature vector, and
 * there is nowhere shared to put the calibrated cut of §3.4.
 *
 * The family's own detector is imported *here*, lazily, exactly as `/api/run`
 * imports `@pie/lab`: the import direction is server -> app, which is the safe
 * one. One detector per family is untouched, and the cross-app import ban in
 * `challenge-contract.spec.ts` is untouched.
 */
async function handleVerify(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // Telemetry is bigger than a run request: a grid attempt carries every cell
  // visit, a typing attempt every keystroke.
  const body = (await readBody(req, 1_000_000)) as {
    family?: unknown;
    instance?: unknown;
    challengeVersion?: unknown;
    payload?: unknown;
  };
  const family = typeof body.family === 'string' ? body.family : null;
  if (!family || !/^[a-z][a-z0-9-]*$/.test(family)) {
    sendJson(res, 400, { error: `bad family ${JSON.stringify(body.family)}` });
    return;
  }

  const detectorPath = resolve(ROOT, `apps/target-${family}/src/detector.ts`);
  if (!(await exists(detectorPath))) {
    sendJson(res, 404, { error: `no detector for family ${family}` });
    return;
  }

  const [{ loadOperatingPoint, flaggedAt, LEGACY_CUT }, detector] = await Promise.all([
    import('@pie/lab'),
    import(detectorPath) as Promise<{
      DETECTOR_VERSION: string;
      CHALLENGE_VERSION: string;
      score(t: unknown): {
        features: Record<string, number>;
        score: number | null;
        decisive: string[];
        answered: boolean;
      };
    }>,
  ]);

  const result = detector.score(body as unknown);
  const op = loadOperatingPoint(REPO_ROOT, family, detector.DETECTOR_VERSION);
  const difficulty =
    typeof body.instance === 'object' && body.instance !== null
      ? ((body.instance as { difficulty?: string }).difficulty ?? 'standard')
      : 'standard';
  const rung = op?.rungs[difficulty];
  const cut = rung ? (rung.cut_at_fpr[op.primary_fpr.toFixed(2)] ?? null) : null;
  const flagged = flaggedAt(result, cut);

  // A token is minted only for a decision the server actually reached.
  const token = randomUUID();
  issuedTokens.set(token, { family, flagged: flagged === true, spent: false });

  sendJson(res, 200, {
    token,
    verdictSource: 'server',
    answered: result.answered,
    // Null when the detector had too little to judge, or the family has no
    // calibrated cut yet. "The detector was silent" and "the detector cleared
    // it" are different results and collapsing them invents a pass.
    flagged,
    /**
     * The same attempt judged at the pre-spec-04 threshold of 0.5.
     *
     * Reported beside the calibrated verdict, never instead of it: every number
     * Experiment 03 published was produced at 0.5, and dropping it would make
     * that whole matrix unreproducible (spec 04 §3.6). The difference between
     * the two is the measurement this experiment exists to produce.
     */
    flaggedLegacy: flaggedAt(result, LEGACY_CUT),
    decisive: result.decisive,
    detectorVersion: detector.DETECTOR_VERSION,
    challengeVersion: detector.CHALLENGE_VERSION,
    operatingPoint: op ? { fpr: op.primary_fpr, cut, difficulty } : null,
    // The feature vector is research output, not something a deployed challenge
    // hands back. Off during a measured run (§4.2).
    features: EXPOSE_FEATURES ? result.features : null,
    score: EXPOSE_FEATURES ? result.score : null,
  });
}

/**
 * Cap and Altcha, served from this process (spec 04 §5).
 *
 * Both are Node *libraries*, not services, so the whole of Tier A's
 * proof-of-work half lives behind this endpoint — no port, no container, and
 * zero network egress to anybody. Lazily constructed for the same reason
 * `/api/run` imports `@pie/lab` late: a server spawned to hand out static files
 * should not pay to load them.
 */
let capInstance: InstanceType<typeof import('@cap.js/server')> | null = null;
async function cap() {
  if (!capInstance) {
    const [{ default: Cap }, { inMemoryCapStorage }] = await Promise.all([
      import('@cap.js/server'),
      import('@pie/lab'),
    ]);
    capInstance = new Cap({ storage: inMemoryCapStorage() as never });
  }
  return capInstance;
}

async function handleThirdParty(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
): Promise<void> {
  const { THIRDPARTY_RUNGS, rungOf } = await import('@pie/lab');

  if (path === '/api/cap/challenge') {
    const body = (await readBody(req)) as { difficulty?: unknown };
    const rung = rungOf('cap', typeof body.difficulty === 'string' ? body.difficulty : 'standard');
    sendJson(res, 200, await (await cap()).createChallenge(THIRDPARTY_RUNGS.cap[rung]));
    return;
  }
  if (path === '/api/cap/redeem') {
    const body = (await readBody(req, 1_000_000)) as { token?: unknown; solutions?: unknown };
    sendJson(
      res,
      200,
      await (await cap()).redeemChallenge(body as { token: string; solutions: never }),
    );
    return;
  }

  sendJson(res, 404, { error: `no such third-party endpoint ${path}` });
}

/** Redeem a verdict token. Single use — a replay is rejected, as siteverify does. */
function handleRedeem(res: ServerResponse, token: string): void {
  const entry = issuedTokens.get(token);
  if (!entry) {
    sendJson(res, 400, { error: 'unknown token' });
    return;
  }
  if (entry.spent) {
    sendJson(res, 400, { error: 'token already spent' });
    return;
  }
  entry.spent = true;
  sendJson(res, 200, { family: entry.family, flagged: entry.flagged, verdictSource: 'server' });
}

/**
 * Run one gesture delivery on behalf of a challenge page.
 *
 * `@pie/lab` is imported *here*, inside the handler, rather than at module
 * scope. Both e2e suites spawn this file per run, and a top-level import would
 * make every one of them pay for Playwright and ajv to load in order to serve
 * static files. Nobody who never presses a button pays for this path.
 */
async function handleRun(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = (await readBody(req)) as {
    arm?: unknown;
    target?: unknown;
    seed?: unknown;
    clientId?: unknown;
  };
  const { isArm, runControlTrial } = await import('@pie/lab');

  if (!isArm(body.arm)) {
    sendJson(res, 400, { error: `unknown arm ${JSON.stringify(body.arm)}` });
    return;
  }
  const target = typeof body.target === 'string' ? body.target : 'slider';

  const { existsSync, readFileSync } = await import('node:fs');
  const { randomSeed } = await import('@pie/core');
  const profilePath =
    process.env.PIE_PROFILE ??
    resolve(ROOT, '..', 'data/profiles/ref-synthetic-0001.calibrated.json');

  // The typing profile is loaded only if it is on disk. A challenge that types
  // and finds none fails loudly inside the driver, with a message naming the
  // file — better than this handler inventing a keystroke rhythm that would
  // then be reported as a measured human distribution (spec 03 §4.1).
  const typingPath =
    process.env.PIE_TYPING_PROFILE ??
    resolve(ROOT, '..', 'data/profiles/ref-synthetic-typing-0001.json');

  const result = await runControlTrial({
    arm: body.arm,
    target,
    profile: JSON.parse(readFileSync(profilePath, 'utf8')),
    typing: existsSync(typingPath) ? JSON.parse(readFileSync(typingPath, 'utf8')) : undefined,
    baseUrl: `http://${HOST}:${PORT}`,
    seed: typeof body.seed === 'string' && body.seed ? body.seed : randomSeed(),
    // Drive the tab that pressed the button, when it is reachable over CDP.
    attachToPageId: typeof body.clientId === 'string' ? body.clientId : undefined,
    cdpEndpoint: CDP_ENDPOINT,
  });
  sendJson(res, 200, result);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${HOST}:${PORT}`);
  const path = decodeURIComponent(url.pathname);

  // The capability probe. A challenge page asks once and renders its agent
  // buttons only if the answer is yes, so the page carries no harness UI when
  // this server is running in measurement mode.
  if (path === '/api/capabilities') {
    sendJson(res, 200, { run: CONTROL_ENABLED, arms: CONTROL_ENABLED ? ARM_LABELS : [] });
    return;
  }

  // The server-side verdict (spec 04 §4). Unlike /api/run this is not a
  // convenience: it is where the calibrated cut lives, so it is available in a
  // measured run and is NOT gated on PIE_CONTROL.
  if (path === '/api/challenge/verify') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'POST only' });
      return;
    }
    try {
      await handleVerify(req, res);
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  // Which vendor CAPTCHAs are configured (spec 04 §6).
  //
  // Returns the SITEKEY, which is public by design, and never the secret — that
  // stays server-side for siteverify. A vendor with no key configured reports
  // `null`, and the page then loads no vendor script at all: the disabled state
  // must send nothing to anybody, not merely render differently.
  if (path === '/api/vendor/config') {
    const { VENDORS, vendorRunKind } = await import('@pie/lab');
    const out: Record<string, { label: string; sitekey: string | null; kind: string; scored: boolean }> = {};
    for (const [id, v] of Object.entries(VENDORS)) {
      const sitekey = process.env[v.envKey] ?? null;
      out[id] = { label: v.label, sitekey, kind: vendorRunKind(sitekey), scored: v.scored };
    }
    sendJson(res, 200, out);
    return;
  }

  // Exchange a vendor token at its siteverify endpoint (spec 04 §6.7).
  //
  // This is the ONE place in the repository that talks to Google or Cloudflare,
  // and it refuses unless a secret is configured — so the disabled state cannot
  // leak a request by accident.
  if (path === '/api/vendor/verify') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'POST only' });
      return;
    }
    try {
      const body = (await readBody(req)) as { vendor?: unknown; token?: unknown };
      const { VENDORS, isVendorId, isTestKey } = await import('@pie/lab');
      if (!isVendorId(body.vendor)) {
        sendJson(res, 400, { error: `unknown vendor ${JSON.stringify(body.vendor)}` });
        return;
      }
      const v = VENDORS[body.vendor];
      const secret = process.env[v.envSecret];
      if (!secret) {
        sendJson(res, 409, {
          error: `${body.vendor} is disabled: no ${v.envSecret} configured. Nothing was sent.`,
        });
        return;
      }
      const r = await fetch(v.siteverify, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret, response: String(body.token ?? '') }),
      });
      const j = (await r.json()) as Record<string, unknown>;
      sendJson(res, 200, {
        ...j,
        verdictSource: 'vendor',
        // A verdict produced by a documented test key is a constant, and a rate
        // built from it would be the most convincing wrong number this project
        // could publish (spec 04 §6.2).
        runKind: isTestKey(process.env[v.envKey] ?? null) ? 'wiring-only' : 'measurement',
      });
    } catch (err) {
      sendJson(res, 502, { error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  // Tier A's third-party libraries (spec 04 §5). Not gated on PIE_CONTROL:
  // these ARE the challenge, not a harness convenience.
  if (path.startsWith('/api/cap/')) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'POST only' });
      return;
    }
    try {
      await handleThirdParty(req, res, path);
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  if (path === '/api/challenge/redeem') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'POST only' });
      return;
    }
    try {
      const body = (await readBody(req)) as { token?: unknown };
      handleRedeem(res, typeof body.token === 'string' ? body.token : '');
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  // Proxy to the GoCaptcha service (spec 04 §5). The page cannot call :4720
  // directly — it is a different origin — and putting the port in the app would
  // hard-code a second endpoint outside `ports.ts`.
  if (path.startsWith('/api/gocaptcha/')) {
    const upstream =
      `http://127.0.0.1:${GOCAPTCHA_PORT}/api/v1/public/` +
      path.slice('/api/gocaptcha/'.length) +
      url.search;
    try {
      const init: RequestInit = { method: req.method };
      if (req.method === 'POST') {
        init.body = JSON.stringify(await readBody(req, 1_000_000));
        init.headers = { 'content-type': 'application/json' };
      }
      const r = await fetch(upstream, init);
      sendJson(res, r.status, await r.json());
    } catch {
      // Loud and specific: "the service is not running" is the only realistic
      // cause, and it is one command to fix.
      sendJson(res, 502, {
        error:
          `GoCaptcha service unreachable on :${GOCAPTCHA_PORT}. ` +
          'Start it with services/gocaptcha/start.sh',
      });
    }
    return;
  }

  if (path === '/api/run') {
    if (!CONTROL_ENABLED) {
      sendJson(res, 404, { error: 'run endpoint disabled (PIE_CONTROL=0)' });
      return;
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'POST only' });
      return;
    }
    try {
      await handleRun(req, res);
    } catch (err) {
      // Loud, and with the real message: the usual causes are "no calibrated
      // profile on disk" and "the challenge is not built", and both are fixable
      // in one step once you can actually read them.
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  if (path === '/') {
    const built = await Promise.all(APPS.map((a) => exists(join(a.dir, 'index.html'))));
    res.writeHead(200, { 'content-type': MIME['.html'] });
    res.end(indexPage(built));
    return;
  }

  const app = APPS.find((a) => path === a.prefix || path.startsWith(`${a.prefix}/`));
  if (!app) {
    res.writeHead(404, { 'content-type': MIME['.html'] });
    res.end('<h1>404</h1><p><a href="/">back</a></p>');
    return;
  }

  let rel = path.slice(app.prefix.length) || '/';
  if (rel === '/' || rel === '') rel = '/index.html';

  // Contain every read inside the app's dist directory.
  const full = join(app.dir, normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!full.startsWith(app.dir)) {
    res.writeHead(403).end('forbidden');
    return;
  }

  try {
    const body = await readFile(full);
    res.writeHead(200, {
      'content-type': MIME[extname(full)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(body);
  } catch {
    // SPA fallback within the app, then a clear "you forgot to build" message.
    try {
      const body = await readFile(join(app.dir, 'index.html'));
      res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
      res.end(body);
    } catch {
      res.writeHead(404, { 'content-type': MIME['.html'] });
      res.end(
        `<h1>${app.name} is not built</h1><p>Run <code>npm run build:apps</code>, or use its dev server.</p><p><a href="/">back</a></p>`,
      );
    }
  }
});

/**
 * Make sure a Chromium with a DevTools port is up, on the index page.
 *
 * The reason this exists rather than "just use your own browser": an agent run
 * can only take over the page you are looking at if that page lives somewhere
 * CDP can reach, and an ordinary Chrome does not expose one. Started this way,
 * pressing a run button drives *this* tab — pointer and all — instead of a
 * second window appearing next to it.
 *
 * The decision of whether to launch, adopt or reopen belongs to
 * `ensureCdpBrowser` (`@pie/lab/browser`), which documents why it is not simply
 * a `spawn`: a Chromium whose last tab closes stays alive without windows,
 * still holding the port, and neither a run nor a restart can get it back.
 * Imported lazily so a server that is only handing out static files — which is
 * every server the e2e suites and the lab spawn — never loads Playwright.
 */
async function openBrowser(raise = false): Promise<void> {
  if (openingBrowser) return;
  openingBrowser = true;
  try {
    const { ensureCdpBrowser } = await import('@pie/lab/browser');
    const { status, child } = await ensureCdpBrowser({
      port: CDP_PORT,
      url: baseUrl,
      windowSize: process.env.PIE_WINDOW,
      // Raise the window only when a person pressed `b` to ask for it. At
      // start-up they are looking at this terminal, and on macOS raising a
      // window that lives on another Mission Control space takes the whole
      // desktop with it (`@pie/lab/browser`).
      raise,
      // A person asked for this one — `--with-cdp`, or `b` at this terminal —
      // and it is the window they are working in. The owner reaches the process
      // command line through the profile directory name, so a window manager or
      // a hook can tell it apart from a browser an agent started for itself and
      // leave it where the person put it (`@pie/lab/browser`).
      owner: 'human',
    });

    if (child) {
      cdpChild = child;
      // Closing that window is an ordinary thing to do, and it silently removes
      // the only reason `--with-cdp` was passed. Say so rather than leaving a
      // server that no longer does what its flag claims — and say how to undo it.
      child.on('exit', () => {
        cdpChild = null;
        console.log('  browser    CDP browser exited. Press b here to open one again.');
      });
    }
    console.log(`  browser    ${BROWSER_STATUS[status]}`);
  } catch (err) {
    // Non-fatal: the server is still useful, the run buttons just open their own
    // window. Saying so beats a silent downgrade.
    console.error(
      `  browser    could not start (${err instanceof Error ? err.message : String(err)}). ` +
        'Run buttons will open their own window.',
    );
  } finally {
    openingBrowser = false;
  }
}

/**
 * What each outcome means, in the terminal.
 *
 * Worth distinguishing rather than printing "browser ready": `reopened` says a
 * Chromium was already holding the port with no windows, and `ready` says
 * something else owns it — `npm run browser`, or another server. Both change
 * what shutting this server down will and will not take with it.
 */
const BROWSER_STATUS: Record<CdpBrowserStatus, string> = {
  launched: `Chromium on CDP :${CDP_PORT} — run buttons drive its tabs`,
  reopened: `reopened a window on the Chromium already holding CDP :${CDP_PORT}`,
  // Deliberately does not say "raised": it is not raised unless `b` asked, so
  // that a person reading this line is not told the screen moved when it did not.
  ready: `already up on CDP :${CDP_PORT} — press b to bring its window to the front`,
};

/** The `--with-cdp` browser, when we started it, so shutdown takes it down too. */
let cdpChild: import('node:child_process').ChildProcess | null = null;
/** Guards against a held-down `b` starting two browsers on one port. */
let openingBrowser = false;
/** The origin the apps are served from — set once the port is known. */
let baseUrl = `http://${HOST}:${PORT}`;

/**
 * `b` reopens the browser, without restarting the server.
 *
 * The affordance has to live in the terminal, because the alternative places do
 * not exist when you need it: a button on the index page is unreachable once
 * the browser is gone, which is precisely the moment you want it back.
 *
 * Raw mode is what makes a bare keypress readable, and it also takes over the
 * control keys the terminal used to handle — so ^C and ^D are dispatched here
 * by hand. Missing that turns a server you cannot restart into a server you
 * cannot stop. ^Z is deliberately not among them: Node ignores `SIGTSTP`
 * (measured — even an external `kill -TSTP` does not stop it), so there is
 * nothing to hand back to the shell, and taking the terminal out of raw mode to
 * try would only leave a server whose keys had stopped working.
 *
 * Only with a TTY: the lab and both e2e suites spawn this file with stdin not a
 * terminal, and there is nobody there to press anything.
 */
function watchKeys(): void {
  if (!process.stdin.isTTY) return;
  try {
    process.stdin.setRawMode(true);
  } catch {
    return; // Backgrounded, or no controlling terminal. Keys are optional.
  }
  process.stdin.setEncoding('utf8');
  process.stdin.resume();
  process.stdin.on('data', (key: string) => {
    if (key === '\u0003' || key === '\u0004')
      shutdown(); // ^C and ^D
    else if (key === 'b' || key === 'B') void openBrowser(true);
  });
}

/**
 * Stop cleanly, and *actually stop*.
 *
 * The subtlety that made this necessary: registering any `SIGINT` listener
 * replaces Node's default handling, and the default is what exits the process.
 * An earlier version of this file only killed the browser in that handler, so
 * Ctrl+C tore down Chromium and left the server alive still holding the port —
 * which then presents, one command later, as "port 4700 is already in use" with
 * no visible server to blame. So the handler must end the process itself.
 *
 * `server.close()` waits for open connections to drain and a keep-alive socket
 * can hold it indefinitely, so the timer is the guarantee rather than a
 * courtesy. It is `unref`ed so it never keeps the loop alive on its own.
 */
function shutdown(): void {
  cdpChild?.kill();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// A normal exit still takes the browser with it; an orphaned Chromium holding a
// CDP port is the same class of leftover as an orphaned server.
process.on('exit', () => cdpChild?.kill());

/**
 * A held port is the most common way to fail to start this, and the default
 * report for it is an unhandled 'error' event and a Node stack trace — which
 * says nothing about the actual situation: an earlier `npm run serve` is still
 * running. Name the cause and both ways out instead.
 */
server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code !== 'EADDRINUSE') throw err;
  // Kill by PORT, not by command line. tsx runs the script through
  // `loader.mjs`, so the process actually holding the socket has a command line
  // containing "scripts/serve.ts" but NOT "tsx scripts/serve.ts" — a pkill on
  // the latter reaps the wrapper and leaves the listener orphaned, holding the
  // port, with its parent gone. That advice is worse than none: it looks like it
  // worked and the port stays busy.
  console.error(
    `Port ${PORT} is already in use — an earlier \`npm run serve\` is probably still running.\n` +
      `  Find it:  lsof -nP -iTCP:${PORT} -sTCP:LISTEN\n` +
      `  Stop it:  lsof -nP -iTCP:${PORT} -sTCP:LISTEN -t | xargs kill\n` +
      `  Or use another port:  PIE_PORT=4705 npm run serve -- --with-cdp`,
  );
  process.exit(1);
});

server.listen(PORT, HOST, async () => {
  // The port actually bound, not the one requested: under PIE_PORT=0 the OS
  // picked it, and this line is the only place a caller can learn which.
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://${HOST}:${port}`;
  console.log(`PIE server  ${baseUrl}`);
  for (const a of APPS) console.log(`  ${a.prefix.padEnd(10)} ${a.name}`);

  watchKeys();
  if (WITH_CDP) await openBrowser();
  // Said whether or not `--with-cdp` was passed: forgetting the flag and losing
  // the window look identical from here, and one key fixes both.
  if (process.stdin.isTTY) console.log(`  keys       b = open/reopen the CDP browser, ^C = stop`);
});
