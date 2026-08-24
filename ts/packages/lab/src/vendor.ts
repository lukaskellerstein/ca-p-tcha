/**
 * Vendor-hosted CAPTCHAs — Tier B (spec 04 §6). **Off by default.**
 *
 * reCAPTCHA, hCaptcha and Turnstile are the only CAPTCHAs in this survey that
 * actually judge *behaviour*. Everything self-hostable that was measured for
 * spec 04 §5 turned out not to: GoCaptcha's every mode is a geometry compare
 * and Cap is proof-of-work. So this tier is the only route to the question
 * Experiment 04 exists to answer against a detector written to resist — and to
 * spec 03's family 7, invisible/passive scoring, with a *real* risk score
 * rather than one we invented.
 *
 * ## Why it ships disabled
 *
 * These send traffic to a third party. `.claude/rules/13-research-ethics.md`
 * puts that in a tier that needs **Lukas' authorisation in writing, one vendor
 * at a time**, recorded in the run record. This file therefore contains no
 * keys, reads them only from the environment, and every consumer treats an
 * absent key as "do not contact anybody" rather than as a default.
 *
 * Nothing here decides that a run may happen. It makes the run *possible* and
 * makes every unsafe version of it fail loudly.
 */

/** The four vendor families, and how each one is wired (spec 04 §6.7). */
export const VENDORS = {
  recaptcha2: {
    label: 'reCAPTCHA v2 (checkbox)',
    envKey: 'PIE_RECAPTCHA_V2_SITEKEY',
    envSecret: 'PIE_RECAPTCHA_V2_SECRET',
    script: 'https://www.google.com/recaptcha/api.js',
    siteverify: 'https://www.google.com/recaptcha/api/siteverify',
    tokenField: 'g-recaptcha-response',
    /** v3 returns a score; v2 returns only success. */
    scored: false,
  },
  recaptcha3: {
    label: 'reCAPTCHA v3 (score)',
    envKey: 'PIE_RECAPTCHA_V3_SITEKEY',
    envSecret: 'PIE_RECAPTCHA_V3_SECRET',
    script: 'https://www.google.com/recaptcha/api.js?render=',
    siteverify: 'https://www.google.com/recaptcha/api/siteverify',
    tokenField: 'g-recaptcha-response',
    /**
     * The reason Tier B exists at all: a float in [0,1] where "1.0 is very
     * likely a good interaction, 0.0 is very likely a bot". Spec 03 declined to
     * replicate family 7 because its verdict would be "an opaque vendor risk
     * score we would be inventing" — this is the real one.
     */
    scored: true,
  },
  hcaptcha: {
    label: 'hCaptcha',
    envKey: 'PIE_HCAPTCHA_SITEKEY',
    envSecret: 'PIE_HCAPTCHA_SECRET',
    script: 'https://js.hcaptcha.com/1/api.js',
    siteverify: 'https://api.hcaptcha.com/siteverify',
    tokenField: 'h-captcha-response',
    scored: false,
  },
  turnstile: {
    label: 'Cloudflare Turnstile',
    envKey: 'PIE_TURNSTILE_SITEKEY',
    envSecret: 'PIE_TURNSTILE_SECRET',
    script: 'https://challenges.cloudflare.com/turnstile/v0/api.js',
    siteverify: 'https://challenges.cloudflare.com/turnstile/v0/siteverify',
    tokenField: 'cf-turnstile-response',
    scored: false,
  },
} as const;

export type VendorId = keyof typeof VENDORS;

export function isVendorId(v: unknown): v is VendorId {
  return typeof v === 'string' && v in VENDORS;
}

/**
 * The documented dummy keys, and why a run against one measures nothing.
 *
 * Every vendor publishes keys so a developer can wire the widget up without a
 * real site. They are the first thing anyone reaches for, and their verdicts are
 * **constants**:
 *
 *   Turnstile `1x…AA`  always passes; `2x…AB` always blocks; `3x…FF` forces
 *                      an interactive challenge
 *   hCaptcha  `10000000-…-000000000001`  always issues a passcode without
 *                      asking a question — the docs state the test keys
 *                      "provide no anti-bot protection"
 *   reCAPTCHA `6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI`  "You will always get
 *                      No CAPTCHA and all verification requests will pass"
 *
 * So `1.00 answered, 0.00 flagged` against one of these is not a finding. It is
 * arithmetic, and unlabelled it would be the most convincing wrong number this
 * project could publish (spec 04 §6.2).
 *
 * A public sitekey is not a secret, which is what makes committing this list
 * both safe and necessary: the check has to be mechanical.
 */
export const TEST_SITEKEYS: ReadonlySet<string> = new Set([
  // Cloudflare Turnstile
  '1x00000000000000000000AA',
  '1x00000000000000000000BB',
  '2x00000000000000000000AB',
  '2x00000000000000000000BB',
  '3x00000000000000000000FF',
  // hCaptcha
  '10000000-ffff-ffff-ffff-000000000001',
  '20000000-ffff-ffff-ffff-000000000002',
  '30000000-ffff-ffff-ffff-000000000003',
  // Google reCAPTCHA
  '6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI',
]);

/** Is this a documented dummy key, whose verdict is a constant? */
export function isTestKey(sitekey: string | null | undefined): boolean {
  return typeof sitekey === 'string' && TEST_SITEKEYS.has(sitekey);
}

/**
 * How many vendor trials a run may execute, hard-capped in code (spec 04 §6.3).
 *
 * The ethics protocol says "low volume, and cap it in code before the run" — a
 * research N is tens, not thousands, and the cap belongs where it cannot be
 * forgotten rather than in a paragraph someone means to honour.
 */
export const VENDOR_TRIAL_CAP = 30;

export class VendorRunRefused extends Error {}

/**
 * The gate every vendor run passes, or does not happen.
 *
 * Deliberately a throw rather than a boolean: a caller that ignores a `false`
 * sends traffic to Google. There is no way to ignore this.
 */
export function assertVendorRunAllowed(opts: {
  vendor: VendorId;
  sitekey: string | null;
  /** Lukas' written authorisation for THIS vendor, quoted into the run record. */
  authorisation: string | null | undefined;
  trials: number;
  /** Whether the runner will use a fresh browser profile per trial. */
  freshProfilePerTrial: boolean;
}): void {
  const { vendor, sitekey, authorisation, trials, freshProfilePerTrial } = opts;

  if (!sitekey) {
    throw new VendorRunRefused(
      `${vendor}: no sitekey configured. Tier B ships disabled; set ${VENDORS[vendor].envKey} in .env.`,
    );
  }
  if (!authorisation || authorisation.trim().length === 0) {
    throw new VendorRunRefused(
      `${vendor}: no authorisation recorded. A vendor run sends traffic to a third party and ` +
        'needs Lukas naming this vendor in writing, quoted in the run record ' +
        '(.claude/rules/13-research-ethics.md). Approval for one vendor is never approval ' +
        'for another.',
    );
  }
  if (trials > VENDOR_TRIAL_CAP) {
    throw new VendorRunRefused(
      `${vendor}: ${trials} trials exceeds the cap of ${VENDOR_TRIAL_CAP}. A research N is tens, ` +
        'not thousands, and the pace must be something a person could plausibly produce.',
    );
  }
  if (!freshProfilePerTrial) {
    throw new VendorRunRefused(
      `${vendor}: refusing to run without a fresh browser profile per trial (spec 04 §6.4). ` +
        'Measured, a fresh Playwright context already isolates cookies and storage as ' +
        'completely as a fresh profile does, so this is belt-and-braces rather than the ' +
        'decisive isolation the spec claimed — but a vendor run is exactly where the cheap ' +
        'extra margin is worth taking. What NEITHER fixes is the shared IP, and that residual ' +
        'dependence between trials has to be stated in any result.',
    );
  }
}

/**
 * What a run against this sitekey is worth.
 *
 * `wiring-only` is not a softer measurement, it is *no* measurement: the
 * verdict was decided by the vendor's documentation, not by the trial. The
 * report renders no rate for such a row (spec 04 §6.2).
 */
export function vendorRunKind(sitekey: string | null): 'wiring-only' | 'measurement' | 'disabled' {
  if (!sitekey) return 'disabled';
  return isTestKey(sitekey) ? 'wiring-only' : 'measurement';
}
