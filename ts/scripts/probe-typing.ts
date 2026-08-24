/**
 * Does the typing path actually land text in the field? (diagnostic)
 *
 * The agent perceives the input at exactly the right coordinates and delivers
 * keystrokes with the right rhythm, yet the page reports `answered: false` and
 * stays `undetermined`. A delivery receipt only measures *timing*, so it cannot
 * tell "the keys were dispatched" from "the keys reached the input". This asks
 * the page itself after each step.
 *
 *   npx tsx scripts/probe-typing.ts
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { PIEDriver } from '../packages/lab/src/driver.js';
import { deliver } from '../packages/pie-mcp/src/delivery.js';

const ROOT = resolve(import.meta.dirname, '../..');
const load = (p: string) => JSON.parse(readFileSync(resolve(ROOT, p), 'utf8'));

const profile = load('data/profiles/ref-synthetic-0001.calibrated.json');
const typingProfile = load('data/profiles/ref-synthetic-typing-0001.json');

const browser = await chromium.connectOverCDP('http://127.0.0.1:4709');
const ctx = browser.contexts()[0];
// Reuse an EXISTING mounted tab, exactly as the MCP's activePage() does,
// instead of creating a fresh one.
let page = ctx.pages()[ctx.pages().length - 1];
if (process.env.PROBE_REUSE !== '1' || !page) {
  page = await ctx.newPage();
  await page.setViewportSize({ width: 756, height: 413 });
  await page.goto('http://127.0.0.1:4700/quiz/');
} else {
  console.log('REUSING existing tab:', page.url());
}
// Make a DIFFERENT tab the active one, so the tab we type into is in the
// background — the state the MCP leaves it in when the browser holds two tabs.
if (process.env.PROBE_BACKGROUND === '1') {
  const other = await ctx.newPage();
  await other.goto('about:blank');
  await other.bringToFront();
  console.log('typing into a BACKGROUND tab');
}
await page.waitForSelector('#answer');

const expected = (await page.getAttribute('#question', 'data-answer')) ?? '';
const centre = async (sel: string) => {
  const b = (await page.locator(sel).boundingBox()) as { x: number; y: number; width: number; height: number };
  return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
};
const at = await centre('#answer');
const submitAt = await centre('#submit');
console.log(`expected=${expected}  #answer=${JSON.stringify(at)}  #submit=${JSON.stringify(submitAt)}`);

const driver = new PIEDriver(
  { click: profile, move: profile, drag: profile },
  { typing: typingProfile, cdp: true },
);

// Exactly what the MCP's `pie_type` runs, rather than the driver call my first
// probe used — that is the only remaining difference from a working run.
const typeReceipt = await deliver(page, driver, { kind: 'type', into: at, text: expected });
console.log('deliver(type) receipt ->', JSON.stringify(typeReceipt.typingFidelity)?.slice(0, 160));
console.log(
  'after typeInto ->',
  JSON.stringify(
    await page.evaluate(() => ({
      value: (document.querySelector('#answer') as HTMLInputElement | null)?.value,
      activeElement: document.activeElement?.id ?? document.activeElement?.tagName,
    })),
  ),
);

await deliver(page, driver, { kind: 'click', at: submitAt });
await page.waitForTimeout(500);
console.log(
  'after click ->',
  JSON.stringify(
    await page.evaluate(() => {
      const t = (window as unknown as { __pie_target?: { getState(): unknown } }).__pie_target;
      return {
        value: (document.querySelector('#answer') as HTMLInputElement | null)?.value,
        state: t?.getState(),
      };
    }),
  ),
);

await page.close();
await browser.close();
