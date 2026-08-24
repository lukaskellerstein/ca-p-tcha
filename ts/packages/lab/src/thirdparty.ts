/**
 * Third-party CAPTCHAs, self-hosted (spec 04 §5 — Tier A).
 *
 * The point of these is not that they are harder. It is that **we did not write
 * them**: their thresholds and mechanisms were chosen by people who deploy
 * them, so they are an external anchor for the confound spec 04 §1 exists to
 * resolve. Our own eleven detectors were all cut at a hand-picked 0.5, and
 * without something written to resist there is no way to tell "this family does
 * not separate an agent" from "we wrote a weak detector".
 *
 * ## Zero egress
 *
 * Cap runs entirely on this machine — it is a Node *library*, not a service, so
 * there is no port, no container and no network call to anybody. That is what keeps them in the same authorisation tier as
 * `apps/target-slider` rather than in the vendor tier of §6
 * (`.claude/rules/13-research-ethics.md`).
 *
 * ## What proof-of-work actually measures
 *
 * Spec 03 §2.3 declined to *replicate* proof-of-work on the grounds that it
 * contains no human signal — an agent passes it exactly as a browser does. That
 * reasoning holds, and it is why `answered` and `flagged` are both degenerate
 * here. What it missed is that PoW's defence was never behavioural: **it is
 * economic**, and economics are measurable. So this family reports a third
 * kind of column — the wall-clock a client spends per solve — and the question
 * it answers is whether that cost is even visible next to the minutes an agent
 * already spends on inference (spec 04 §5.2).
 */

/**
 * The versions this was built against, recorded because a library update
 * changes the detector under you (spec 04 §8.6, `thirdparty_version`).
 */
export const THIRDPARTY_VERSIONS = {
  '@cap.js/server': '4.0.5',
  '@cap.js/widget': '0.1.57',
} as const;

/**
 * Cap's storage contract, in memory.
 *
 * Cap hands the caller the whole persistence problem, which is the right
 * decision for a library and means we supply it. In memory because a challenge
 * is meaningful for the life of one attempt: persisting it would outlive the
 * thing it describes, exactly as with the verdict tokens in `serve.ts`.
 */
export function inMemoryCapStorage() {
  const challenges = new Map<string, { data: unknown; expires: number }>();
  const tokens = new Map<string, number>();
  const now = () => Date.now();
  return {
    challenges: {
      async store(token: string, data: unknown) {
        challenges.set(token, { data, expires: now() + 600_000 });
      },
      async read(token: string) {
        const e = challenges.get(token);
        if (!e || e.expires < now()) return null;
        return e.data;
      },
      async delete(token: string) {
        challenges.delete(token);
      },
      async deleteExpired() {
        for (const [k, v] of challenges) if (v.expires < now()) challenges.delete(k);
      },
    },
    tokens: {
      async store(key: string, expires: number) {
        tokens.set(key, expires);
      },
      async get(key: string) {
        const e = tokens.get(key);
        return e && e >= now() ? e : null;
      },
      async delete(key: string) {
        tokens.delete(key);
      },
      async deleteExpired() {
        for (const [k, v] of tokens) if (v < now()) tokens.delete(k);
      },
    },
  };
}

/** Difficulty rungs mapped onto each library's own cost knob (spec 04 §5.6). */
export const THIRDPARTY_RUNGS = {
  cap: {
    // `challengeCount` x `challengeDifficulty` is Cap's work factor.
    easy: { challengeCount: 10, challengeSize: 32, challengeDifficulty: 3 },
    standard: { challengeCount: 30, challengeSize: 32, challengeDifficulty: 4 },
    hard: { challengeCount: 50, challengeSize: 32, challengeDifficulty: 5 },
  },
} as const;

export type ThirdPartyRung = keyof (typeof THIRDPARTY_RUNGS)['cap'];

export function rungOf(family: 'cap', name: string): ThirdPartyRung {
  return name in THIRDPARTY_RUNGS[family] ? (name as ThirdPartyRung) : 'standard';
}
