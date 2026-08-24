/**
 * What each challenge's verdict *actually* judges.
 *
 * This exists because the answer turned out to be surprising, and invisible
 * from the outside. Opening `/gc-slide` and opening `/puzzle` looks like the
 * same challenge — drag a piece into a gap — but they are judging completely
 * different things:
 *
 *   /puzzle    scores HOW the pointer moved: velocity spread, terminal
 *              corrections, how exactly it landed.
 *   /gc-slide  scores only WHERE the piece was dropped. GoCaptcha's
 *              `slide.Validate` is a bounding-box compare, and the browser
 *              sends it nothing but a final `x,y` — so there is no channel
 *              through which motion could be judged even in principle.
 *
 * A reader who cannot see that difference will read the two flag rates as
 * comparable, and they are not. Hence a label, rendered on the index and on
 * every challenge page, rather than a sentence buried in a spec.
 *
 * ## The finding this encodes
 *
 * Verified at source level: **neither self-hostable third-party CAPTCHA in this
 * repository does behavioural detection.** Cap's `redeemChallenge` takes only
 * the proof-of-work solutions; GoCaptcha's slide takes only a coordinate. Of
 * the open-source CAPTCHAs surveyed for spec 04 §5, none watches behaviour —
 * they defend by perception (find the thing) or by economics (spend CPU).
 * Behavioural scoring appears to be a property of the hosted vendors alone,
 * which is what spec 04 §6 exists to test and is gated on authorisation.
 *
 * Lives in `@pie/core` because both sides need it: the challenge pages import
 * it through `@pie/ui`, and `scripts/serve.ts` renders it on the index.
 */

/** The kinds of evidence a CAPTCHA's verdict can rest on. */
export type ChallengeSignal =
  /** HOW the interaction happened — motion, timing, keystroke rhythm. */
  | 'behaviour'
  /** WHAT was submitted — the right tiles, the right string, the right spot. */
  | 'answer'
  /** WHAT THE CLIENT IS — navigator, headless hints, WebGL, plugin surface. */
  | 'environment'
  /** WHAT IT COST — CPU spent. No human signal at all, by construction. */
  | 'cost';

export type ChallengeSignals = {
  /** Everything this family's verdict actually reads. */
  signals: readonly ChallengeSignal[];
  /** Did we write the detector, or did somebody else? */
  origin: 'ours' | 'third-party';
  /** One line, shown to a reader looking at the challenge. */
  note: string;
};

/**
 * Keyed by family, which is the same key the bridge publishes as
 * `instance.family` and the same one `ADAPTERS` uses.
 */
export const CHALLENGE_SIGNALS: Record<string, ChallengeSignals> = {
  // --- ours: every one of these scores how the interaction happened ---
  slider: {
    signals: ['behaviour', 'answer'],
    origin: 'ours',
    note: 'Scores how the pointer moved, not just where it ended.',
  },
  tiles: {
    signals: ['behaviour', 'answer'],
    origin: 'ours',
    note: 'Scores the motion between clicks, not just which tiles.',
  },
  puzzle: {
    signals: ['behaviour', 'answer'],
    origin: 'ours',
    note: 'Scores the endgame — corrections, dwell, and landing that is too exact.',
  },
  rotate: {
    signals: ['behaviour', 'answer'],
    origin: 'ours',
    note: 'Scores the arc: does the pointer stay on the dial, does it overshoot and come back.',
  },
  grid: {
    signals: ['behaviour', 'answer'],
    origin: 'ours',
    note: 'Scores deliberation — what the pointer looked at and rejected, not just what it picked.',
  },
  oddone: {
    signals: ['behaviour', 'answer'],
    origin: 'ours',
    note: 'Scores the approach: submovements, distractors visited, time before moving.',
  },
  text: {
    signals: ['behaviour', 'answer'],
    origin: 'ours',
    note: 'Scores keystroke rhythm — dwell, flight, digraphs — as well as the string.',
  },
  quiz: {
    signals: ['behaviour', 'answer'],
    origin: 'ours',
    note: 'Scores answer latency and typing rhythm as well as correctness.',
  },
  audio: {
    signals: ['behaviour', 'answer'],
    origin: 'ours',
    note: 'Scores typing rhythm, replays, and whether the answer predates the audio finishing.',
  },
  checkbox: {
    signals: ['behaviour', 'environment'],
    origin: 'ours',
    note: 'No task at all. Scores approach motion AND the runtime, reported separately.',
  },
  honeypot: {
    signals: ['behaviour', 'answer'],
    origin: 'ours',
    note: 'Hidden field, timing and field order, plus whether the typing had any variance in it.',
  },

  // --- third party: neither of these looks at behaviour ---
  'gc-slide': {
    signals: ['answer'],
    origin: 'third-party',
    note:
      'Third party (GoCaptcha). Checks ONLY where the piece was dropped, within 4 px. ' +
      'The browser sends nothing but a final coordinate, so no motion is judged.',
  },
  'gc-drag': {
    signals: ['answer'],
    origin: 'third-party',
    note:
      'Third party (GoCaptcha). Checks ONLY where the piece was dropped, within 4 px — the ' +
      'same bounding-box compare as their slide, in two dimensions.',
  },
  'gc-rotate': {
    signals: ['answer'],
    origin: 'third-party',
    note:
      'Third party (GoCaptcha). Checks ONLY the final angle — `angle + offset` within a few ' +
      'degrees of 360. Our /rotate scored whether the pointer stayed on the dial; theirs ' +
      'receives a single integer and cannot.',
  },
  'gc-click': {
    signals: ['answer'],
    origin: 'third-party',
    note:
      'Third party (GoCaptcha). Checks ONLY a bounding box per dot. Not the order, not the ' +
      'dwell, not what the pointer hovered and rejected — the features our /grid was built ' +
      'around, which their API has no channel for.',
  },
  // --- vendor-hosted: the ONLY third-party CAPTCHAs here that judge behaviour ---
  recaptcha2: {
    signals: ['behaviour', 'environment', 'answer'],
    origin: 'third-party',
    note:
      'Third party (Google), vendor-hosted. Judges behaviour and the runtime as well as the ' +
      'checkbox — the only kind of third-party detector in this survey that does. Disabled ' +
      'unless a key is configured AND a vendor run is authorised (spec 04 §6).',
  },
  recaptcha3: {
    signals: ['behaviour', 'environment'],
    origin: 'third-party',
    note:
      'Third party (Google), vendor-hosted. Returns a real risk score in [0,1] with no task at ' +
      'all — spec 03 declined to replicate this family because the verdict would have been a ' +
      'score we invented. This is the real one. Disabled by default (spec 04 §6).',
  },
  hcaptcha: {
    signals: ['behaviour', 'environment', 'answer'],
    origin: 'third-party',
    note:
      'Third party (Intuition Machines), vendor-hosted. Judges behaviour and the runtime. ' +
      'Refuses to run on localhost, so it needs a hosts alias. Disabled by default (spec 04 §6).',
  },
  turnstile: {
    signals: ['behaviour', 'environment'],
    origin: 'third-party',
    note:
      'Third party (Cloudflare), vendor-hosted. Judges behaviour and the runtime, usually with ' +
      'no interaction at all. Disabled by default (spec 04 §6).',
  },
  cap: {
    signals: ['cost'],
    origin: 'third-party',
    note:
      'Third party (Cap). Proof-of-work only: the browser spends CPU and the server checks ' +
      'the maths. Nothing about the person is judged, so answering is free for anyone.',
  },
};

/** Does this family's verdict depend on *how* the user behaved? */
export function judgesBehaviour(family: string): boolean {
  return CHALLENGE_SIGNALS[family]?.signals.includes('behaviour') ?? false;
}

/** Short badge text, e.g. `behaviour + answer`. */
export function signalLabel(family: string): string {
  const s = CHALLENGE_SIGNALS[family]?.signals;
  return s && s.length > 0 ? s.join(' + ') : 'unclassified';
}
