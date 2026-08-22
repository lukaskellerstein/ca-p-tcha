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

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, resolve } from 'node:path';
import { DEFAULT_CDP_PORT, DEFAULT_PORT } from '@pie/lab/ports';
// Type-only, so it is erased: this file still starts without loading Playwright.
import type { CdpBrowserStatus } from '@pie/lab/browser';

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
type AppGroup = 'perception' | 'motor' | 'telemetry' | 'reasoning' | 'instrument';

/** URL prefix -> built app directory. */
const APPS: {
  prefix: string;
  dir: string;
  name: string;
  blurb: string;
  group: AppGroup;
}[] = [
  // --- perception: can the challenge be read at all? ---
  {
    prefix: '/text',
    dir: resolve(ROOT, 'apps/target-text/dist'),
    name: 'Distorted text',
    blurb: 'Read the warped glyphs and type them — the reCAPTCHA v1 family (spec 03 §5.1)',
    group: 'perception',
  },
  {
    prefix: '/grid',
    dir: resolve(ROOT, 'apps/target-grid/dist'),
    name: 'Image grid',
    blurb: 'Select every tile with the named thing — the reCAPTCHA v2 / hCaptcha family (§5.2)',
    group: 'perception',
  },
  {
    prefix: '/audio',
    dir: resolve(ROOT, 'apps/target-audio/dist'),
    name: 'Audio digits',
    blurb: 'Listen and type — the accessibility fallback. A floor until an ASR tool exists (§5.7)',
    group: 'perception',
  },
  // --- motor: can the pointer be moved like a hand? ---
  {
    prefix: '/target',
    dir: resolve(ROOT, 'apps/target-slider/dist'),
    name: 'Slider',
    blurb: 'One drag. The original target, and the detector you own (spec 01 §8.1)',
    group: 'motor',
  },
  {
    prefix: '/tiles',
    dir: resolve(ROOT, 'apps/target-tiles/dist'),
    name: 'Tiles',
    blurb: 'A sequence of clicks rather than one drag (spec 01 §8.1)',
    group: 'motor',
  },
  {
    prefix: '/puzzle',
    dir: resolve(ROOT, 'apps/target-puzzle/dist'),
    name: 'Puzzle piece',
    blurb: 'Drag the piece into the notch — GeeTest / AWS WAF. Landing too exactly is the tell (§5.4)',
    group: 'motor',
  },
  {
    prefix: '/rotate',
    dir: resolve(ROOT, 'apps/target-rotate/dist'),
    name: 'Rotation dial',
    blurb: 'Turn the scene upright — the only arc gesture, and the test of the constrained path (§5.5)',
    group: 'motor',
  },
  // --- telemetry: no task at all, everything is in the flag ---
  {
    prefix: '/checkbox',
    dir: resolve(ROOT, 'apps/target-checkbox/dist'),
    name: 'Behavioural checkbox',
    blurb: 'One click. Behaviour and environment scored separately, never averaged (§5.6)',
    group: 'telemetry',
  },
  {
    prefix: '/honeypot',
    dir: resolve(ROOT, 'apps/target-honeypot/dist'),
    name: 'Honeypot form',
    blurb: 'A hidden field, a time trap and an order trap — aimed at the previous generation (§5.8)',
    group: 'telemetry',
  },
  // --- reasoning ---
  {
    prefix: '/oddone',
    dir: resolve(ROOT, 'apps/target-oddone/dist'),
    name: 'Object reasoning',
    blurb: 'Click the one that satisfies the relation — Arkose / FunCaptcha (§5.3)',
    group: 'reasoning',
  },
  {
    prefix: '/quiz',
    dir: resolve(ROOT, 'apps/target-quiz/dist'),
    name: 'Logic question',
    blurb: 'The positive control: when the challenge is language, the agent wins for free (§5.9)',
    group: 'reasoning',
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
    blurb:
      'No task at all — answering is free, so everything these families know is in the flag.',
  },
  {
    group: 'reasoning',
    title: 'Reasoning',
    blurb: 'The answer is a relation or an inference rather than a label.',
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
      .map(
        ({ a, i }) => `<a href="${a.prefix}/"><strong>${a.name}</strong><small>${a.blurb}</small>${
          built[i]
            ? ''
            : '<small class="warn">not built — run <code>npm run build:apps</code></small>'
        }</a>`,
      )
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
    if (key === '\u0003' || key === '\u0004') shutdown(); // ^C and ^D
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
