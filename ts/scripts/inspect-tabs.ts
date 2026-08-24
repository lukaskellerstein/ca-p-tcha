/**
 * What is on every tab of the shared CDP browser right now? (diagnostic)
 *
 * Opens no page of its own, so it can be run straight after a trial without
 * changing what it is describing. Prints, per tab: the URL, whether the
 * challenge bridge is mounted, the challenge's own verdict, and the value of a
 * text field if the page has one — which together say whether perception,
 * delivery and verdict-reading were all looking at the same tab.
 */

import { chromium } from 'playwright';

const browser = await chromium.connectOverCDP(
  process.env.PIE_CDP_ENDPOINT ?? 'http://127.0.0.1:4709',
);
const contexts = browser.contexts();
const pages = contexts.flatMap((c, ci) => c.pages().map((p) => [ci, p] as const));
console.log(`${contexts.length} context(s), ${pages.length} tab(s)`);

for (const [i, [ci, page]] of pages.entries()) {
  const info = await page
    .evaluate(() => {
      const t = (window as { __pie_target?: { getState(): Record<string, unknown> } }).__pie_target;
      const input = document.querySelector('input') as HTMLInputElement | null;
      const state = t?.getState?.();
      return {
        mounted: Boolean(t),
        verdict: state?.verdict ?? null,
        answered: state?.answered ?? null,
        solved: state?.solved ?? null,
        inputValue: input?.value ?? null,
      };
    })
    .catch((e: Error) => ({ error: e.message.slice(0, 60) }));
  console.log(`  [ctx ${ci}] [${i}] ${page.url()}`);
  console.log(`      ${JSON.stringify(info)}`);
}

await browser.close();
