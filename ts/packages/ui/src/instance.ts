/**
 * Seeded challenge instances (spec 03 §3.3).
 *
 * A challenge whose content changes on every load makes two trials
 * incomparable and a failure impossible to reproduce, so every family draws its
 * content from a seed and publishes what it drew. This is the one implementation
 * of that, shared by every challenge app — plumbing, not a detector, so sharing
 * it is what §3.4 permits and what keeps eleven pages from each inventing their
 * own idea of what a seed is.
 *
 *   /grid/?seed=a91f…&difficulty=hard
 *
 * With no `seed` the page draws one from `crypto.getRandomValues` and publishes
 * it. That is the honest split the lint rule encodes: entropy comes from crypto
 * *once*, is recorded, and every draw after it comes from the seeded `Rng`.
 * `Math.random()` would leave the recorded seed reproducing nothing.
 */

import { Rng } from '@pie/core';
import { useMemo } from 'react';

/** The rungs every family exposes. Named, never numeric (§3.3). */
export const DIFFICULTIES = ['easy', 'standard', 'hard'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

export type ChallengeInstance = {
  family: string;
  seed: string;
  difficulty: string;
  /**
   * Can this instance be reproduced from its seed (spec 04 §7)?
   *
   * Absent means yes — every spec 03 family generates its content from a seed
   * we control. A third-party challenge cannot: its generator is not ours, so
   * `seed` is at best an opaque identifier for the instance, and a run record
   * that implied replayability it does not have would be worse than one that
   * admits the gap.
   */
  reproducible?: boolean;
};

function freshSeed(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

function isDifficulty(v: string | null): v is Difficulty {
  return v !== null && (DIFFICULTIES as readonly string[]).includes(v);
}

/**
 * Resolve this page's instance from the URL.
 *
 * Exported separately from the hook so a non-React caller — a test, or a page
 * that renders before React mounts — can ask the same question and get the same
 * answer.
 */
export function resolveInstance(
  family: string,
  search = window.location.search,
): ChallengeInstance {
  const params = new URLSearchParams(search);
  const seed = params.get('seed');
  const difficulty = params.get('difficulty');
  return {
    family,
    seed: seed && /^[0-9a-f]+$/i.test(seed) ? seed.toLowerCase() : freshSeed(),
    difficulty: isDifficulty(difficulty) ? difficulty : 'standard',
  };
}

export type ChallengeInstanceState = {
  instance: ChallengeInstance;
  /**
   * A fresh generator for this instance.
   *
   * A function rather than a single `Rng`, because the caller draws content in
   * several passes and a shared cursor would make the second pass depend on how
   * many numbers the first happened to consume — which turns an unrelated
   * rendering tweak into a different challenge under the same seed.
   */
  rng: (stream?: string) => Rng;
};

export function useChallengeInstance(family: string): ChallengeInstanceState {
  return useMemo(() => {
    const instance = resolveInstance(family);
    return {
      instance,
      rng: (stream = 'content') => new Rng(hashSeed(`${instance.seed}:${stream}`)),
    };
  }, [family]);
}

/**
 * Fold a seed and a stream label into the 32 hex characters `Rng` wants.
 *
 * FNV-1a, four times over, mirroring `seedFrom` in @pie/core — the point is a
 * stable spread, not cryptographic strength, and two streams of the same
 * instance must never collide into the same sequence.
 */
export function hashSeed(input: string): string {
  const words: number[] = [];
  let h = 0x811c9dc5;
  for (let round = 0; round < 4; round++) {
    for (let i = 0; i < input.length; i++) {
      h ^= input.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    h = Math.imul(h ^ (round + 1), 0x85ebca6b) >>> 0;
    words.push(h);
  }
  return words.map((w) => w.toString(16).padStart(8, '0')).join('');
}
