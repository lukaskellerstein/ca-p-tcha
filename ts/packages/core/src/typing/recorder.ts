/**
 * The keystroke recorder (spec 03 §4.1).
 *
 * The pointer recorder's twin, and serialised into the page the same way — so
 * the same constraint applies: `keyRecorderMain` may not reference anything at
 * module scope, because none of it exists on the other side of the wire.
 *
 * Two jobs, and they are the same two the pointer recorder has. In the capture
 * studio it records a human typing, which is what the fitter consumes. In the
 * lab it reads back what the page *actually received*, so a delivered key
 * sequence can be diffed against the one that was asked for — the closed-loop
 * check of §8.2, applied to keystrokes. Delivery through CDP is not lossless,
 * and a run that assumes it is measures the transport.
 */

import type { KeyEvent } from './profile.js';

export type KeyRecorderStartOptions = {
  /** CSS selector to record on. Defaults to the whole document. */
  selector?: string;
};

export type KeyRecording = {
  keys: KeyEvent[];
  /** Focus (or start of recording) to the first keypress, ms. */
  focus_to_first_key_ms: number;
};

export type KeyRecorderHandle = {
  start(opts?: KeyRecorderStartOptions): void;
  stop(): KeyRecording;
  peek(): KeyRecording;
  isRecording(): boolean;
  count(): number;
  reset(): void;
};

declare global {
  interface Window {
    __pie_key_recorder?: KeyRecorderHandle;
  }
}

/** Body of the injected keystroke recorder. Self-contained by construction. */
export function keyRecorderMain(): void {
  const w = window as unknown as Window & { __pie_key_recorder?: unknown };
  if (w.__pie_key_recorder) return;

  type K = { key: string; down: number; up: number };

  let keys: K[] = [];
  // A key held while another is pressed (rolling over) means two keys are down
  // at once, so the open press is looked up by name rather than assumed to be
  // the last one. Getting this wrong turns fast typing into negative dwells.
  let open: Record<string, number> = {};
  let recording = false;
  let startedAt = 0;
  let firstKeyAt: number | null = null;
  let target: Document | Element = document;

  const onDown = (ev: Event): void => {
    if (!recording) return;
    const e = ev as KeyboardEvent;
    // Auto-repeat is the keyboard, not the hand.
    if (e.repeat) return;
    if (firstKeyAt === null) firstKeyAt = e.timeStamp;
    open[e.key] = e.timeStamp;
  };

  const onUp = (ev: Event): void => {
    if (!recording) return;
    const e = ev as KeyboardEvent;
    const down = open[e.key];
    if (down === undefined) return;
    delete open[e.key];
    keys.push({ key: e.key, down, up: e.timeStamp });
  };

  const snapshot = (): { keys: K[]; focus_to_first_key_ms: number } => ({
    keys: keys.slice().sort((a, b) => a.down - b.down),
    focus_to_first_key_ms: firstKeyAt === null ? 0 : firstKeyAt - startedAt,
  });

  const handle = {
    start(opts?: { selector?: string }): void {
      keys = [];
      open = {};
      firstKeyAt = null;
      recording = true;
      startedAt = performance.now();
      target = (opts?.selector ? document.querySelector(opts.selector) : null) ?? document;
      target.addEventListener('keydown', onDown, true);
      target.addEventListener('keyup', onUp, true);
    },
    stop(): { keys: K[]; focus_to_first_key_ms: number } {
      recording = false;
      target.removeEventListener('keydown', onDown, true);
      target.removeEventListener('keyup', onUp, true);
      return snapshot();
    },
    peek: snapshot,
    isRecording: (): boolean => recording,
    count: (): number => keys.length,
    reset(): void {
      keys = [];
      open = {};
      firstKeyAt = null;
    },
  };

  (w as { __pie_key_recorder?: unknown }).__pie_key_recorder = handle;
}

/**
 * The keystroke recorder as an IIFE string.
 *
 * The `__name` shim is here for the same reason as in the pointer recorder:
 * esbuild's `keepNames` rewrites inner function declarations to call a helper
 * defined at module scope, which does not travel with `toString()`. Without the
 * shim the page throws on injection, the install fails silently, and every
 * typing-fidelity reading comes back null.
 */
export function keyRecorderSource(): string {
  return (
    `(function(){if(typeof globalThis.__name!=='function'){` +
    `globalThis.__name=function(target){return target;};}})();\n` +
    `(${keyRecorderMain.toString()})();`
  );
}
