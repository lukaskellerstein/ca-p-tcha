/**
 * The page recorder (PIE §5.1).
 *
 * `recorderMain` is serialised into the page — by Playwright in the lab, and by
 * a <script> tag in the local capture app — so it must be entirely
 * self-contained. It may not reference anything at module scope, because none
 * of that exists on the other side of the wire.
 *
 * The critical detail is `getCoalescedEvents()`. The browser delivers at most
 * one `pointermove` per animation frame (~60 Hz) while the device polls at
 * 125-1000 Hz. Without coalesced events you capture a frame-aligned decimation
 * of the gesture and your profile describes the compositor, not the human.
 */

import type { GestureKind, RawTrace } from '../types.js';

export type RecorderStartOptions = {
  gesture?: GestureKind;
  /** CSS selector of the element to record on. Defaults to the whole document. */
  selector?: string;
  /** Stop automatically on pointerup. */
  stopOnPointerUp?: boolean;
};

export type RecorderHandle = {
  start(opts?: RecorderStartOptions): void;
  stop(): RawTrace;
  peek(): RawTrace;
  isRecording(): boolean;
  count(): number;
  reset(): void;
  coalescedSupported(): boolean;
};

declare global {
  interface Window {
    __pie_recorder?: RecorderHandle;
  }
}

/** Body of the injected recorder. Self-contained by construction. */
export function recorderMain(): void {
  const w = window as unknown as Window & { __pie_recorder?: unknown };
  if (w.__pie_recorder) return;

  type S = { x: number; y: number; t: number };

  let samples: S[] = [];
  let recording = false;
  let t0: number | null = null;
  let pointerType = 'unknown';
  let usedCoalesced = false;
  let sawFractional = false;
  let gesture = 'drag';
  let target: EventTarget = document;

  const supportsCoalesced =
    typeof PointerEvent !== 'undefined' &&
    typeof (PointerEvent.prototype as { getCoalescedEvents?: unknown }).getCoalescedEvents ===
      'function';

  if (!supportsCoalesced) {
    // Loud, per §5.1: a capture without coalesced events is frame-limited and
    // the resulting profile is not a description of a human.
    console.warn(
      '[PIE recorder] getCoalescedEvents() is unavailable. Capture will be frame-limited ' +
        '(~60 Hz) and the fitted profile will describe the compositor, not the hand.',
    );
  }

  function push(x: number, y: number, t: number): void {
    if (t0 === null) t0 = t;
    if (!Number.isInteger(x) || !Number.isInteger(y)) sawFractional = true;
    samples.push({ x, y, t: t - t0 });
  }

  function onMove(ev: Event): void {
    if (!recording) return;
    const pe = ev as PointerEvent;
    pointerType = pe.pointerType || pointerType;
    const anyPe = pe as PointerEvent & { getCoalescedEvents?: () => PointerEvent[] };
    if (typeof anyPe.getCoalescedEvents === 'function') {
      const list = anyPe.getCoalescedEvents();
      if (list && list.length > 0) {
        if (list.length > 1) usedCoalesced = true;
        for (const c of list) push(c.clientX, c.clientY, c.timeStamp);
        return;
      }
    }
    push(pe.clientX, pe.clientY, pe.timeStamp);
  }

  function onDown(ev: Event): void {
    if (!recording) return;
    const pe = ev as PointerEvent;
    pointerType = pe.pointerType || pointerType;
    push(pe.clientX, pe.clientY, pe.timeStamp);
  }

  function onUp(ev: Event): void {
    if (!recording) return;
    const pe = ev as PointerEvent;
    push(pe.clientX, pe.clientY, pe.timeStamp);
  }

  function build(): unknown {
    // Device hint: a real mouse reports integer clientX/Y; trackpads and
    // high-DPI pointers report fractions. Touch is authoritative from pointerType.
    let hint = 'unknown';
    if (pointerType === 'touch' || pointerType === 'pen') hint = 'touch';
    else if (pointerType === 'mouse') hint = sawFractional ? 'trackpad' : 'mouse';

    return {
      samples: samples.slice(),
      meta: {
        device_hint: hint,
        viewport: { w: window.innerWidth, h: window.innerHeight },
        dpr: window.devicePixelRatio || 1,
        coalesced_events_used: usedCoalesced,
        pointer_type: pointerType,
        gesture,
      },
    };
  }

  const handle = {
    start(opts?: { gesture?: string; selector?: string; stopOnPointerUp?: boolean }): void {
      samples = [];
      t0 = null;
      usedCoalesced = false;
      sawFractional = false;
      pointerType = 'unknown';
      gesture = (opts && opts.gesture) || 'drag';
      const sel = opts && opts.selector;
      target = (sel ? document.querySelector(sel) : null) || document;
      recording = true;
      if (opts && opts.stopOnPointerUp) {
        target.addEventListener(
          'pointerup',
          () => {
            recording = false;
          },
          { once: true },
        );
      }
    },
    stop(): unknown {
      recording = false;
      return build();
    },
    peek(): unknown {
      return build();
    },
    isRecording(): boolean {
      return recording;
    },
    count(): number {
      return samples.length;
    },
    reset(): void {
      samples = [];
      t0 = null;
    },
    coalescedSupported(): boolean {
      return supportsCoalesced;
    },
  };

  // Capture phase on the document: the page's own handlers cannot stop us
  // seeing the gesture, and we never interfere with them.
  document.addEventListener('pointermove', onMove, { capture: true, passive: true });
  document.addEventListener('pointerdown', onDown, { capture: true, passive: true });
  document.addEventListener('pointerup', onUp, { capture: true, passive: true });

  // The handle is structurally a RecorderHandle; it is typed loosely inside this
  // function because the function is serialised into the page and cannot refer
  // to any of this module's types at run time.
  (w as { __pie_recorder?: unknown }).__pie_recorder = handle;
}

/**
 * The recorder as an IIFE string — the single injection path, used by the
 * `<script>` tag on the capture page and by Playwright's addInitScript alike.
 *
 * The `__name` shim is not decoration. TypeScript here is transpiled by esbuild
 * with `keepNames`, which rewrites every inner function declaration as
 * `__name(function f(){}, "f")` and defines that helper at *module* scope. Ship
 * `recorderMain.toString()` into a page and the helper does not come with it:
 * the page throws "__name is not defined" the moment the recorder runs, the
 * install silently fails, and the lab's delivery check quietly reports null for
 * every trial instead of failing loudly.
 */
export function recorderSource(): string {
  return (
    `(function(){if(typeof globalThis.__name!=='function'){` +
    `globalThis.__name=function(target){return target;};}})();\n` +
    `(${recorderMain.toString()})();`
  );
}

/** True if the trace looks frame-limited rather than device-rate (§5.4). */
export function isFrameLimited(trace: RawTrace): boolean {
  const s = trace.samples;
  if (s.length < 5) return true;
  const gaps: number[] = [];
  for (let i = 1; i < s.length; i++) gaps.push(s[i].t - s[i - 1].t);
  gaps.sort((a, b) => a - b);
  const med = gaps[Math.floor(gaps.length / 2)];
  return med >= 12;
}
