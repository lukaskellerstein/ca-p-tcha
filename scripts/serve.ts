/**
 * Static server for the local pages (PIE §0, §8.1).
 *
 *   /          index of the two pages
 *   /capture   the capture app (§5.1) — record real human traces
 *   /target    the local slider challenge the lab shoots at (§8.1)
 *   /recorder.js  the injected recorder, generated from src/capture/recorder.ts
 *
 * Localhost only, and it serves nothing outside app/.
 */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { recorderSource } from '../src/capture/recorder.js';

const ROOT = resolve(import.meta.dirname, '../app');
const PORT = Number(process.env.PIE_PORT ?? 3000);
const HOST = '127.0.0.1';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const INDEX = `<!doctype html>
<meta charset="utf-8"><title>PIE</title>
<style>
  body{font:15px/1.6 ui-sans-serif,system-ui,sans-serif;max-width:44rem;margin:60px auto;padding:0 20px;color-scheme:light dark}
  a{display:block;padding:14px 16px;border:1px solid #8884;border-radius:10px;margin:10px 0;text-decoration:none;color:inherit}
  a:hover{border-color:#888a}
  small{color:#8a8a8a;display:block;margin-top:2px}
  code{font-family:ui-monospace,Menlo,monospace;font-size:12px}
</style>
<h1>PIE — Parametric Imitation Engine</h1>
<a href="/capture"><strong>Capture</strong><small>Record real human drags and export them for fitting (§5.1)</small></a>
<a href="/target"><strong>Slider target</strong><small>The local challenge the red-team lab runs against (§8.1)</small></a>
<p><small>Adversarial harness for a detector you own. Target URL defaults to <code>localhost</code>; nothing else is hardcoded anywhere (§0).</small></p>
`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${HOST}:${PORT}`);
  let path = decodeURIComponent(url.pathname);

  try {
    if (path === '/') {
      res.writeHead(200, { 'content-type': MIME['.html'] });
      res.end(INDEX);
      return;
    }
    if (path === '/recorder.js') {
      res.writeHead(200, { 'content-type': MIME['.js'], 'cache-control': 'no-store' });
      res.end(recorderSource());
      return;
    }

    if (path.endsWith('/')) path = path.slice(0, -1);
    if (!extname(path)) path = `${path}/index.html`;

    // Contain every read inside app/.
    const full = join(ROOT, normalize(path).replace(/^(\.\.[/\\])+/, ''));
    if (!full.startsWith(ROOT)) {
      res.writeHead(403).end('forbidden');
      return;
    }

    const body = await readFile(full);
    res.writeHead(200, {
      'content-type': MIME[extname(full)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': MIME['.html'] });
    res.end('<h1>404</h1><p><a href="/">back</a></p>');
  }
});

server.listen(PORT, HOST, () => {
  console.log(`PIE server  http://${HOST}:${PORT}`);
  console.log(`  /capture  record human traces`);
  console.log(`  /target   local slider challenge`);
});
