import { useCallback, useEffect, useRef, useState } from 'react';
import { fitTypingProfileWithReport, MIN_KEYSTROKES, type RawTypingTrace } from '@pie/core';

/**
 * The `type` capture surface (spec 03 §4.1).
 *
 * Four families end in typed input, and until this existed there was nothing to
 * fit a keystroke profile from — so every text challenge would have been
 * delivered with an instant `fill()` and flagged by construction, measuring the
 * delivery instead of the image.
 *
 * BIOMETRIC, and more identifying than pointer motion. Keystroke dynamics
 * identify people; the exported file goes to `data/raw/`, is gitignored, and
 * never leaves this machine. Only the fitted aggregate is publishable (spec 03
 * §0). The prompts below are ordinary English rather than anything personal,
 * because what is being measured is rhythm, not content — and because the
 * digraph effect is a property of language, so random glyphs would carry too few
 * common pairs to fit it.
 */
const PROMPTS = [
  'the quick harbour lantern',
  'crimson meadow by the river',
  'otter badger sparrow salmon',
  'please send the schedule for next week',
  'seventeen and three make twenty',
  'a kettle, an anchor and a candle',
];

export type TypingSurfaceProps = {
  onTrace: (trace: RawTypingTrace) => void;
  onReject: (reason: string) => void;
  traces: readonly RawTypingTrace[];
};

export function TypingSurface({ onTrace, onReject, traces }: TypingSurfaceProps): JSX.Element {
  const [index, setIndex] = useState(0);
  const [value, setValue] = useState('');
  const keysRef = useRef<{ key: string; down: number; up: number }[]>([]);
  const openRef = useRef<Record<string, number>>({});
  const shownAtRef = useRef(performance.now());
  const firstKeyRef = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const prompt = PROMPTS[index % PROMPTS.length];

  const next = useCallback(() => {
    keysRef.current = [];
    openRef.current = {};
    firstKeyRef.current = null;
    shownAtRef.current = performance.now();
    setValue('');
    setIndex((i) => i + 1);
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const submit = useCallback(() => {
    const keys = keysRef.current.filter((k) => k.key.length === 1 || k.key === 'Backspace');
    if (value !== prompt) {
      // A trace of someone typing something else is not a trace of them typing
      // this. Rejecting is right: the digraph fit reads the *text*, so a
      // mismatched pair would attribute one pair's timing to another.
      onReject('Text does not match the prompt — retype it exactly, then press Enter.');
      return;
    }
    if (keys.length < 6) {
      onReject('Too few keystrokes recorded — was the field focused the whole time?');
      return;
    }
    onTrace({
      keys,
      meta: {
        text: prompt,
        focus_to_first_key_ms:
          firstKeyRef.current === null ? 0 : firstKeyRef.current - shownAtRef.current,
        layout_hint: navigator.language || 'unknown',
      },
    });
    next();
  }, [next, onReject, onTrace, prompt, value]);

  // A live fit, so a bad capture session is visible now rather than at fitting
  // time — the same reason the pointer surfaces analyse every trace as it lands.
  const preview = (() => {
    if (traces.length < 3) return null;
    try {
      return fitTypingProfileWithReport(traces, { source: 'capture' });
    } catch {
      return null;
    }
  })();

  const keystrokes = traces.reduce((n, t) => n + t.keys.length, 0);

  return (
    <div>
      <p className="prompt-line">
        Type this, exactly, then press <kbd>Enter</kbd>:
      </p>
      <p className="prompt-text">{prompt}</p>
      <input
        ref={inputRef}
        className="typing-input"
        value={value}
        autoComplete="off"
        spellCheck={false}
        placeholder="type here"
        onKeyDown={(ev) => {
          if (ev.repeat) return;
          if (ev.key === 'Enter') {
            submit();
            return;
          }
          if (firstKeyRef.current === null) firstKeyRef.current = ev.timeStamp;
          openRef.current[ev.key] = ev.timeStamp;
        }}
        onKeyUp={(ev) => {
          const down = openRef.current[ev.key];
          if (down === undefined) return;
          delete openRef.current[ev.key];
          keysRef.current.push({ key: ev.key, down, up: ev.timeStamp });
        }}
        onChange={(ev) => setValue(ev.target.value)}
      />
      <p className="note" style={{ marginTop: 10 }}>
        <strong>{keystrokes}</strong> keystrokes across {traces.length} traces —{' '}
        {keystrokes < MIN_KEYSTROKES
          ? `at least ${MIN_KEYSTROKES} before a profile means anything`
          : 'enough to fit'}
        . Mistype and correct it normally: the backspaces are part of what is being measured.
      </p>
      {preview && (
        <p className="note">
          live fit — dwell {preview.profile.dwell_ms.mu.toFixed(0)}±
          {preview.profile.dwell_ms.sigma.toFixed(0)} ms, flight{' '}
          {preview.profile.flight_ms.mu.toFixed(0)}±{preview.profile.flight_ms.sigma.toFixed(0)} ms,
          digraph ×{preview.profile.digraph.common_multiplier.toFixed(2)}, corrections{' '}
          {(preview.profile.corrections.rate_per_char * 100).toFixed(1)}%/char
        </p>
      )}
    </div>
  );
}
