/**
 * Procedurally drawn scene objects (spec 03 §0, §5.2, §5.3).
 *
 * Every pixel a challenge shows is generated here, from a seeded `Rng`. No
 * vendor imagery, no scraped corpus, nothing downloaded: a family is replicated
 * by reimplementing *what it asks the user to do*, which is a published product
 * behaviour, not by copying what it ships.
 *
 * It buys two things beyond the ethics rule. Every instance replays exactly from
 * its seed, which is what makes a flagged trial reproducible; and difficulty
 * becomes a parameter — clutter, occlusion, contrast and size — rather than a
 * different set of files.
 *
 * The stated limitation, which the thesis has to carry (§9): canvas objects have
 * clean edges, no motion blur and no photographic noise, so this is a difficulty
 * *floor*. A model that reads these at 95% has not been shown to read
 * photographs at 95%.
 *
 * This is content, not detection. Two families drawing from one vocabulary is
 * fine and DRY; two families sharing a *detector* would be one family measured
 * twice, and that is what §3.4 forbids.
 */

import type { Rng } from '@pie/core';

export type SceneKind =
  | 'bicycle'
  | 'car'
  | 'traffic-light'
  | 'tree'
  | 'house'
  | 'boat'
  | 'umbrella'
  | 'arrow';

export const SCENE_KINDS: readonly SceneKind[] = [
  'bicycle',
  'car',
  'traffic-light',
  'tree',
  'house',
  'boat',
  'umbrella',
  'arrow',
];

/** Plural label for a prompt: "select every tile with a **bicycle**". */
export const SCENE_LABEL: Record<SceneKind, string> = {
  bicycle: 'bicycle',
  car: 'car',
  'traffic-light': 'traffic light',
  tree: 'tree',
  house: 'house',
  boat: 'boat',
  umbrella: 'umbrella',
  arrow: 'arrow',
};

export type DrawOptions = {
  /** Mirror horizontally — the whole point of the "facing left" relation. */
  flip?: boolean;
  /** Ink colour. Defaults to a high-contrast neutral. */
  colour?: string;
  /** 0 = flat, 1 = full jitter in the strokes. */
  wobble?: number;
};

type Ctx = CanvasRenderingContext2D;

/** Draw `kind` centred in a `size`-square box whose top-left is (x, y). */
export function drawObject(
  ctx: Ctx,
  kind: SceneKind,
  x: number,
  y: number,
  size: number,
  rng: Rng,
  opts: DrawOptions = {},
): void {
  ctx.save();
  ctx.translate(x + size / 2, y + size / 2);
  if (opts.flip) ctx.scale(-1, 1);
  ctx.scale(size / 100, size / 100);
  ctx.translate(-50, -50);
  ctx.lineWidth = 4;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = opts.colour ?? '#e6e6e6';
  ctx.fillStyle = opts.colour ?? '#e6e6e6';

  const w = opts.wobble ?? 0;
  const j = () => (w > 0 ? rng.gaussian(0, 2.2 * w) : 0);

  switch (kind) {
    case 'bicycle':
      circle(ctx, 26 + j(), 66 + j(), 18, false);
      circle(ctx, 74 + j(), 66 + j(), 18, false);
      path(ctx, [
        [26, 66],
        [44, 34],
        [66, 34],
        [74, 66],
        [46, 66],
        [44, 34],
      ]);
      path(ctx, [
        [62, 34],
        [70, 26],
      ]);
      break;
    case 'car':
      path(ctx, [
        [14, 62],
        [22, 42],
        [62, 42],
        [78, 58],
        [86, 62],
      ]);
      path(ctx, [
        [14, 62],
        [86, 62],
      ]);
      circle(ctx, 30 + j(), 68, 10, false);
      circle(ctx, 70 + j(), 68, 10, false);
      break;
    case 'traffic-light':
      rect(ctx, 36, 12, 28, 62, false);
      circle(ctx, 50, 26, 7, true);
      circle(ctx, 50, 43, 7, true);
      circle(ctx, 50, 60, 7, true);
      path(ctx, [
        [50, 74],
        [50, 92],
      ]);
      break;
    case 'tree':
      path(ctx, [
        [50, 12],
        [76, 58],
        [24, 58],
      ]);
      path(ctx, [
        [50, 34],
        [70, 72],
        [30, 72],
      ]);
      rect(ctx, 45, 72, 10, 18, true);
      break;
    case 'house':
      path(ctx, [
        [18, 48],
        [50, 20],
        [82, 48],
      ]);
      rect(ctx, 26, 48, 48, 40, false);
      rect(ctx, 44, 64, 14, 24, false);
      break;
    case 'boat':
      path(ctx, [
        [16, 66],
        [84, 66],
        [70, 84],
        [30, 84],
      ]);
      path(ctx, [
        [50, 66],
        [50, 18],
      ]);
      path(ctx, [
        [52, 22],
        [78, 60],
        [52, 60],
      ]);
      break;
    case 'umbrella':
      arc(ctx, 50, 52, 32, Math.PI, 2 * Math.PI);
      path(ctx, [
        [50, 52],
        [50, 88],
      ]);
      arc(ctx, 60, 88, 10, Math.PI * 0.55, Math.PI * 1.35);
      break;
    case 'arrow':
      path(ctx, [
        [18, 50],
        [78, 50],
      ]);
      path(ctx, [
        [56, 30],
        [80, 50],
        [56, 70],
      ]);
      break;
  }
  ctx.restore();
}

/**
 * Clutter: strokes and specks that belong to no object.
 *
 * The cheap difficulty knob, and the honest one — it degrades the *image*
 * rather than the task, which is what a real distorted challenge does.
 */
export function drawClutter(
  ctx: Ctx,
  w: number,
  h: number,
  rng: Rng,
  amount: number,
  colour = '#8a8a8a',
): void {
  ctx.save();
  ctx.strokeStyle = colour;
  ctx.fillStyle = colour;
  const strokes = Math.round(amount * 14);
  for (let i = 0; i < strokes; i++) {
    ctx.globalAlpha = rng.uniform(0.15, 0.5);
    ctx.lineWidth = rng.uniform(0.6, 2.4);
    ctx.beginPath();
    ctx.moveTo(rng.uniform(0, w), rng.uniform(0, h));
    ctx.lineTo(rng.uniform(0, w), rng.uniform(0, h));
    ctx.stroke();
  }
  const specks = Math.round(amount * 90);
  for (let i = 0; i < specks; i++) {
    ctx.globalAlpha = rng.uniform(0.1, 0.45);
    ctx.fillRect(rng.uniform(0, w), rng.uniform(0, h), rng.uniform(1, 2.4), rng.uniform(1, 2.4));
  }
  ctx.restore();
}

/** A flat wash so objects are not floating on the page's own background. */
export function drawBackdrop(ctx: Ctx, w: number, h: number, rng: Rng): void {
  const hue = rng.int(190, 250);
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, `hsl(${hue} 18% 22%)`);
  g.addColorStop(1, `hsl(${(hue + 40) % 360} 22% 14%)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

// --- primitives -------------------------------------------------------------

function circle(ctx: Ctx, x: number, y: number, r: number, fill: boolean): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  if (fill) ctx.fill();
  else ctx.stroke();
}

function arc(ctx: Ctx, x: number, y: number, r: number, a0: number, a1: number): void {
  ctx.beginPath();
  ctx.arc(x, y, r, a0, a1);
  ctx.stroke();
}

function rect(ctx: Ctx, x: number, y: number, w: number, h: number, fill: boolean): void {
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  if (fill) ctx.fill();
  else ctx.stroke();
}

function path(ctx: Ctx, pts: readonly (readonly [number, number])[]): void {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (const p of pts.slice(1)) ctx.lineTo(p[0], p[1]);
  ctx.stroke();
}
