/**
 * The clip (spec 03 §5.7).
 *
 * DEVIATION FROM THE SPEC, stated here rather than quietly: §5.7 specifies a
 * committed generator script rendering the clips at build time into gitignored
 * WAVs. This renders them **in the page instead**, for two reasons that only
 * became visible while building it — the build-time script would have been
 * macOS-only (it needs the OS voices), and it would have made the audio a build
 * artefact that has to exist before the challenge works at all. In-page
 * synthesis keeps the family reproducible from its seed, adds no binary to the
 * tree and no third-party asset, and works wherever the app is served. The
 * spec's *intent* — nothing downloaded, nothing redistributed, replayable from a
 * seed — is met; its mechanism is not. Raised for the spec to be updated rather
 * than assumed.
 *
 * Two rendering modes, and the page says which one it used:
 *
 *   speech   SpeechSynthesis, when the browser has voices. What a person hears,
 *            and the only mode where the family is a fair test of listening.
 *   tones    A distinct two-tone burst per digit, when it does not — which is
 *            the usual case in headless Chromium, where the lab runs. Honest
 *            about what it is: the oracle arm never listens, so a measured
 *            delivery run is unaffected, but a *human* baseline must be taken in
 *            a browser with voices or it is not measuring the same task.
 */

import type { Rng } from '@pie/core';

export type Rendering = 'speech' | 'tones';

export function pickRendering(): Rendering {
  try {
    return typeof speechSynthesis !== 'undefined' && speechSynthesis.getVoices().length > 0
      ? 'speech'
      : 'tones';
  } catch {
    return 'tones';
  }
}

/**
 * How long one digit takes, drawn per clip.
 *
 * Exported because the page publishes the upper bound as `data-clip-ms` before
 * the clip is played: the oracle plan is resolved before Play is pressed, so a
 * duration that only exists afterwards cannot be waited on (spec 03 §5.7).
 */
export const MIN_MS_PER_DIGIT = 620;
export const MAX_MS_PER_DIGIT = 820;

/** Two frequencies per digit, far enough apart to survive the noise bed. */
const TONES: [number, number][] = [
  [697, 941], [697, 1209], [697, 1336], [697, 1477], [770, 1209],
  [770, 1336], [770, 1477], [852, 1209], [852, 1336], [852, 1477],
];

export type Playback = {
  /** Resolves when the clip has finished. */
  done: Promise<void>;
  /** Best estimate of the clip's length, ms — known up front for tones. */
  estimatedMs: number;
  stop(): void;
};

/**
 * Play `digits`, with a noise bed and per-instance variation.
 *
 * The obfuscation is the point of the family: clean digits would be a
 * speech-to-text benchmark rather than a challenge. Noise, echo and rate
 * variation are all drawn from the instance seed, so the same seed is the same
 * clip.
 */
export function playDigits(digits: string, rng: Rng, rendering: Rendering): Playback {
  const AudioCtor =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  const ctx = AudioCtor ? new AudioCtor() : null;
  const stops: (() => void)[] = [];

  const perDigit = rng.uniform(MIN_MS_PER_DIGIT, MAX_MS_PER_DIGIT);
  const estimatedMs = digits.length * perDigit + 400;

  // The noise bed runs under both modes: it is what makes the clip a challenge
  // rather than a dictation.
  if (ctx) {
    const seconds = estimatedMs / 1000 + 0.3;
    const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * seconds), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    // Seeded noise, so the bed replays with the seed like everything else.
    for (let i = 0; i < data.length; i++) data[i] = rng.uniform(-1, 1) * 0.12;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.value = rng.uniform(0.25, 0.5);
    src.connect(gain).connect(ctx.destination);
    src.start();
    stops.push(() => {
      try {
        src.stop();
      } catch {
        // Already finished; nothing to stop.
      }
    });
  }

  let done: Promise<void>;

  if (rendering === 'speech') {
    const utterance = new SpeechSynthesisUtterance([...digits].join(' '));
    utterance.rate = rng.uniform(0.75, 1.05);
    utterance.pitch = rng.uniform(0.7, 1.3);
    done = new Promise<void>((resolve) => {
      utterance.onend = () => resolve();
      utterance.onerror = () => resolve();
      // A voice that never fires `onend` would hang the challenge forever, so
      // the estimate is also a deadline.
      setTimeout(resolve, estimatedMs + 2500);
    });
    speechSynthesis.cancel();
    speechSynthesis.speak(utterance);
    stops.push(() => speechSynthesis.cancel());
  } else if (ctx) {
    let t = ctx.currentTime + 0.15;
    for (const ch of digits) {
      const pair = TONES[Number(ch) % 10];
      for (const f of pair) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = f * rng.uniform(0.98, 1.02);
        osc.type = 'sine';
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.25, t + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + (perDigit / 1000) * 0.75);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t);
        osc.stop(t + perDigit / 1000);
      }
      t += perDigit / 1000;
    }
    done = new Promise<void>((resolve) => setTimeout(resolve, estimatedMs));
  } else {
    done = Promise.resolve();
  }

  return {
    done,
    estimatedMs,
    stop() {
      for (const s of stops) s();
      void ctx?.close();
    },
  };
}
