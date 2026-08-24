import { chromium } from 'playwright';
const b = await chromium.connectOverCDP('http://127.0.0.1:4709');
const page = b.contexts()[0].pages().at(-1)!;
console.log(JSON.stringify(await page.evaluate(() => {
  const at = (x: number, y: number) => {
    const e = document.elementFromPoint(x, y) as HTMLElement | null;
    return e ? `${e.tagName}${e.id ? '#' + e.id : ''}` : null;
  };
  const r = (s: string) => { const e = document.querySelector(s); if (!e) return null;
    const b = e.getBoundingClientRect(); return { cx: Math.round(b.left + b.width/2), cy: Math.round(b.top + b.height/2) }; };
  return {
    url: location.href,
    viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, zoom: (visualViewport?.scale ?? null) },
    answerBox: r('#answer'), submitBox: r('#submit'),
    at_126_312: at(126, 312), at_261_312: at(261, 312),
  };
}), null, 2));
await b.close();
