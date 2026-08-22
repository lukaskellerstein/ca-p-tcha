/** How far from its target does a generated gesture actually finish? */
import { readFileSync } from 'node:fs';
import { generate, seedFrom } from '@pie/core';
import type { CalibratedProfile } from '@pie/core';

const P: CalibratedProfile = JSON.parse(
  readFileSync('../data/profiles/ref-synthetic-0001.calibrated.json', 'utf8'),
);
const a = { x: 100, y: 400 };
for (const dist of [120, 260, 420]) {
  const b = { x: a.x + dist, y: 400 };
  const errs: number[] = [];
  const signed: number[] = [];
  let overshootPast = 0;
  for (let i = 0; i < 200; i++) {
    const { manifest, internals } = generate(P, a, b, seedFrom(`land-${dist}`, i));
    const last = manifest.samples[manifest.samples.length - 1];
    errs.push(Math.hypot(last.x - b.x, last.y - b.y));
    signed.push(last.x - b.x);
    const maxX = Math.max(...manifest.samples.map((s) => s.x));
    if (maxX > b.x + 1) overshootPast++;
    void internals;
  }
  errs.sort((x, y) => x - y);
  const mean = signed.reduce((s, v) => s + v, 0) / signed.length;
  console.log(
    `chord ${dist}px: |err| median ${errs[100].toFixed(1)} p95 ${errs[190].toFixed(1)} max ${errs[199].toFixed(1)} px` +
      `   signed mean ${mean.toFixed(1)} px   overshot the target at some point: ${overshootPast}/200`,
  );
}
