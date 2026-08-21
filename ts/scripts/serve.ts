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

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, resolve } from 'node:path';
import { DEFAULT_PORT } from '@pie/lab/ports';

const ROOT = resolve(import.meta.dirname, '..');
const PORT = Number(process.env.PIE_PORT ?? DEFAULT_PORT);
const HOST = '127.0.0.1';

/** URL prefix -> built app directory. */
const APPS: { prefix: string; dir: string; name: string; blurb: string }[] = [
  {
    prefix: '/target',
    dir: resolve(ROOT, 'apps/target-slider/dist'),
    name: 'Slider target',
    blurb: 'The local challenge the red-team lab runs against, and the detector you own (§8.1)',
  },
  {
    prefix: '/tiles',
    dir: resolve(ROOT, 'apps/target-tiles/dist'),
    name: 'Tile target',
    blurb: 'A second challenge shape: several clicks rather than one drag (§8.1)',
  },
  {
    prefix: '/capture',
    dir: resolve(ROOT, 'apps/capture-studio/dist'),
    name: 'Capture studio',
    blurb: 'Record real human drags and export them for fitting (§5.1)',
  },
  {
    prefix: '/explorer',
    dir: resolve(ROOT, 'apps/profile-explorer/dist'),
    name: 'Profile explorer',
    blurb: 'Load a profile, move theta, watch the round-trip residuals',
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
  const rows = APPS.map(
    (a, i) => `<a href="${a.prefix}/"><strong>${a.name}</strong><small>${a.blurb}</small>${
      built[i] ? '' : '<small class="warn">not built — run <code>npm run build:apps</code></small>'
    }</a>`,
  ).join('');
  return `<!doctype html>
<meta charset="utf-8"><title>PIE</title>
<style>
  body{font:15px/1.6 ui-sans-serif,system-ui,sans-serif;max-width:44rem;margin:60px auto;padding:0 20px;color-scheme:light dark}
  a{display:block;padding:14px 16px;border:1px solid #8884;border-radius:10px;margin:10px 0;text-decoration:none;color:inherit}
  a:hover{border-color:#888a}
  small{color:#8a8a8a;display:block;margin-top:2px}
  small.warn{color:#c2410c}
  code{font-family:ui-monospace,Menlo,monospace;font-size:12px}
</style>
<h1>PIE — Parametric Imitation Engine</h1>
${rows}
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

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${HOST}:${PORT}`);
  const path = decodeURIComponent(url.pathname);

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

server.listen(PORT, HOST, () => {
  // The port actually bound, not the one requested: under PIE_PORT=0 the OS
  // picked it, and this line is the only place a caller can learn which.
  const { port } = server.address() as AddressInfo;
  console.log(`PIE server  http://${HOST}:${port}`);
  for (const a of APPS) console.log(`  ${a.prefix.padEnd(10)} ${a.name}`);
});
