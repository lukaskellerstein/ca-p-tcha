/** Drive the live CDP session the way a button press does, with progress logs. */
import { chromium } from 'playwright';

const target = process.argv[2] ?? 'grid';
const route = target === 'slider' ? 'target' : target;
const log = (m: string) => console.log(`[${new Date().toISOString().slice(14, 23)}] ${m}`);

log('connecting…');
const browser = await chromium.connectOverCDP('http://127.0.0.1:4709', { timeout: 5000 });
const context = browser.contexts()[0];
log(`connected. pages=${context.pages().length}`);

const page = context.pages()[0];
log(`navigating existing tab to /${route}/ …`);
await page.goto(`http://127.0.0.1:4700/${route}/`, { timeout: 15000 });
await page.waitForFunction(() => window.__pie_target?.ready === true, undefined, { timeout: 15000 });

const info = await page.evaluate(() => ({
  clientId: window.__pie_client_id ?? null,
  inner: { w: innerWidth, h: innerHeight },
  verify: (() => {
    const el = document.querySelector('#verify, #piece-handle, #submit');
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { id: el.id, x: Math.round(b.x), y: Math.round(b.y), belowFold: b.bottom > innerHeight };
  })(),
}));
log(`window=${info.inner.w}x${info.inner.h}  clientId=${info.clientId}`);
log(`key element: ${JSON.stringify(info.verify)}`);

log('POST /api/run …');
const res = await fetch('http://127.0.0.1:4700/api/run', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ arm: 'pie', target, clientId: info.clientId }),
});
const body = (await res.json()) as Record<string, unknown>;
log(`HTTP ${res.status}`);
if (body.error) console.log('ERROR:', String(body.error).slice(0, 500));
else
  console.log(
    JSON.stringify(
      {
        answered: body.answered,
        flagged: body.flagged,
        solved: body.solved,
        verdict: body.verdict,
        score: body.score,
        page: body.page,
        browser: body.browser,
        features: body.features,
      },
      null,
      1,
    ),
  );
log(`tab still open: ${!page.isClosed()}`);
