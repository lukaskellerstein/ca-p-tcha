/**
 * What every challenge claims to judge, checked against what is on disk.
 *
 * `CHALLENGE_SIGNALS` is rendered on the index and on every challenge page as a
 * `behavioural` / `not behavioural` badge, so it is not documentation — it is a
 * factual claim shown to whoever opens the page, and the claim it makes is the
 * central finding of spec 04 §5: **no self-hostable CAPTCHA in this survey
 * judges behaviour.** GoCaptcha compares a bounding box, Cap checks arithmetic.
 *
 * The failure mode this exists to catch is silent in both directions:
 *
 *   - `judgesBehaviour()` returns `false` for a family it has never heard of.
 *     So a new target added without an entry does not throw and does not render
 *     "unclassified" — it renders **"not behavioural"**, which is a specific
 *     false statement about a detector we wrote to score motion.
 *   - A stale entry for a deleted app keeps labelling something that is gone.
 *
 * Neither is visible in a diff, and both put a wrong sentence in front of a
 * reader who is using the badge to decide whether two flag rates are comparable.
 */

import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { CHALLENGE_SIGNALS, judgesBehaviour, signalLabel } from '@pie/core/signals';
import { describe, expect, it } from 'vitest';

const APPS = resolve(import.meta.dirname, '../../../apps');
const FAMILIES = readdirSync(APPS)
  .filter((d) => d.startsWith('target-'))
  .map((d) => d.slice('target-'.length));

/** Self-hostable third parties: the libraries running on this machine. */
const SELF_HOSTED_THIRD_PARTY = ['gc-slide', 'gc-drag', 'gc-rotate', 'gc-click', 'cap'];

/** Vendor-hosted third parties: the ones that ship disabled (spec 04 §6). */
const VENDOR = ['recaptcha2', 'recaptcha3', 'hcaptcha', 'turnstile'];

const ALLOWED = new Set(['behaviour', 'answer', 'environment', 'cost']);

describe('every challenge is classified', () => {
  it('has an entry for every target app on disk', () => {
    // The one that matters: an unlabelled family renders "not behavioural".
    const missing = FAMILIES.filter((f) => !CHALLENGE_SIGNALS[f]);
    expect(missing, `targets with no CHALLENGE_SIGNALS entry: ${missing.join(', ')}`).toEqual([]);
  });

  it('has no entry for an app that does not exist', () => {
    const stale = Object.keys(CHALLENGE_SIGNALS).filter((f) => !FAMILIES.includes(f));
    expect(stale, `CHALLENGE_SIGNALS entries with no target app: ${stale.join(', ')}`).toEqual([]);
  });

  it('draws only on the four kinds of evidence the taxonomy names', () => {
    for (const [family, entry] of Object.entries(CHALLENGE_SIGNALS)) {
      expect(entry.signals.length, `${family} claims no signals at all`).toBeGreaterThan(0);
      for (const signal of entry.signals) {
        expect(ALLOWED, `${family} claims an unknown signal ${signal}`).toContain(signal);
      }
    }
  });

  it('gives every family a note, because the badge alone is not an explanation', () => {
    for (const [family, entry] of Object.entries(CHALLENGE_SIGNALS)) {
      expect(entry.note.length, `${family} has no note`).toBeGreaterThan(20);
    }
  });
});

describe('the finding the badge asserts (spec 04 §5)', () => {
  it('marks no self-hostable third-party CAPTCHA as behavioural', () => {
    // Verified at source: GoCaptcha's slide.Validate is a bounding-box compare
    // and the browser sends only a final coordinate; Cap's redeemChallenge
    // takes only proof-of-work solutions. Neither has a channel through which
    // motion could be judged, even in principle.
    for (const family of SELF_HOSTED_THIRD_PARTY) {
      expect(judgesBehaviour(family), `${family} is marked behavioural`).toBe(false);
    }
  });

  it('marks every vendor-hosted CAPTCHA as behavioural', () => {
    // The reason Tier B exists at all — and the reason it needs authorisation.
    for (const family of VENDOR) {
      expect(judgesBehaviour(family), `${family} is not marked behavioural`).toBe(true);
    }
  });

  it('marks every challenge we wrote as behavioural', () => {
    // If one of ours ever stops scoring behaviour it has become a different
    // kind of instrument, and the survey's own table would be wrong about it.
    const ours = Object.entries(CHALLENGE_SIGNALS).filter(([, e]) => e.origin === 'ours');
    expect(ours.length).toBeGreaterThanOrEqual(11);
    for (const [family] of ours) {
      expect(judgesBehaviour(family), `${family} is ours but not behavioural`).toBe(true);
    }
  });

  it('agrees with itself about who wrote each detector', () => {
    for (const family of [...SELF_HOSTED_THIRD_PARTY, ...VENDOR]) {
      expect(CHALLENGE_SIGNALS[family]?.origin, `${family} origin`).toBe('third-party');
    }
  });

  it('says proof-of-work judges cost and nothing about the person', () => {
    // Cap is the one family where "not flagged" carries no information at all.
    expect(CHALLENGE_SIGNALS.cap?.signals).toEqual(['cost']);
    expect(signalLabel('cap')).toBe('cost');
  });
});

describe('an unknown family', () => {
  it('is labelled unclassified rather than silently described', () => {
    expect(signalLabel('no-such-family')).toBe('unclassified');
  });
});
