import { chromium } from 'playwright';
const b = await chromium.connectOverCDP('http://127.0.0.1:4709');
const ctx = b.contexts()[0];
const pages = ctx.pages();
for (const p of pages.slice(0, -1)) await p.close();
console.log(`closed ${Math.max(0, pages.length - 1)}, ${ctx.pages().length} tab(s) left: ${ctx.pages().map(p=>p.url()).join(', ')}`);
await b.close();
