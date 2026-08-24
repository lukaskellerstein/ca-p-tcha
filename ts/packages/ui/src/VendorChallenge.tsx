/**
 * A vendor-hosted CAPTCHA target — Tier B (spec 04 §6). **Disabled by default.**
 *
 * One component for all four vendors, because they are the same two-step shape:
 * a widget issues a token, and a server exchanges it at a siteverify endpoint.
 * What differs is a script URL and a field name, which is configuration rather
 * than a reason to write four pages.
 *
 * These are the only CAPTCHAs in this survey that actually judge **behaviour**.
 * Everything self-hostable measured for spec 04 §5 turned out not to —
 * GoCaptcha's every mode is a geometry compare, Cap is proof-of-work — so this
 * tier is the only route to the question Experiment 04 exists to answer against
 * a detector written to resist.
 *
 * ## The disabled state is a hard guarantee, not a message
 *
 * With no sitekey configured this component renders an explanation and
 * **injects no script**. That is the whole point: "off by default" has to mean
 * no packet reaches Google or Cloudflare, not that the page looks different.
 * The script tag is created only inside the branch where a key exists.
 *
 * ## And a configured key is still not permission
 *
 * Running a *measured* trial needs Lukas naming the vendor in writing, an N at
 * or below the code cap, and a fresh browser profile per trial — enforced by
 * `assertVendorRunAllowed` on the harness side. This component is what a person
 * can open and look at; it is not the thing that decides a run may happen.
 */

import { useEffect, useRef, useState } from 'react';

export type VendorConfig = {
  label: string;
  sitekey: string | null;
  kind: 'disabled' | 'wiring-only' | 'measurement';
  scored: boolean;
};

export type VendorChallengeProps = {
  vendor: 'recaptcha2' | 'recaptcha3' | 'hcaptcha' | 'turnstile';
  config: VendorConfig | null;
  /** Called with the vendor's token once the widget issues one. */
  onToken: (token: string) => void;
};

const SCRIPTS: Record<VendorChallengeProps['vendor'], (k: string) => string> = {
  recaptcha2: () => 'https://www.google.com/recaptcha/api.js',
  recaptcha3: (k) => `https://www.google.com/recaptcha/api.js?render=${encodeURIComponent(k)}`,
  hcaptcha: () => 'https://js.hcaptcha.com/1/api.js',
  turnstile: () => 'https://challenges.cloudflare.com/turnstile/v0/api.js',
};

const WIDGET_CLASS: Record<VendorChallengeProps['vendor'], string> = {
  recaptcha2: 'g-recaptcha',
  recaptcha3: '',
  hcaptcha: 'h-captcha',
  turnstile: 'cf-turnstile',
};

export function VendorChallenge({ vendor, config, onToken }: VendorChallengeProps): JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    // THE guarantee: no key, no script, no request. Every early return here is
    // a packet not sent to a third party.
    if (!config?.sitekey) return;
    const host = hostRef.current;
    if (!host) return;

    const el = document.createElement('div');
    if (WIDGET_CLASS[vendor]) el.className = WIDGET_CLASS[vendor];
    el.setAttribute('data-sitekey', config.sitekey);
    el.setAttribute('data-callback', '__pie_vendor_token');
    host.replaceChildren(el);

    (window as unknown as Record<string, unknown>).__pie_vendor_token = (t: string) => onToken(t);

    const script = document.createElement('script');
    script.src = SCRIPTS[vendor](config.sitekey);
    script.async = true;
    script.defer = true;
    script.onload = () => setLoaded(true);
    document.head.appendChild(script);

    return () => {
      script.remove();
      delete (window as unknown as Record<string, unknown>).__pie_vendor_token;
    };
  }, [vendor, config?.sitekey, onToken]);

  if (!config || config.kind === 'disabled') {
    return (
      <div className="vendor-disabled">
        <p>
          <strong>Not configured — nothing has been sent to {config?.label ?? 'this vendor'}.</strong>
        </p>
        <p>
          Tier B ships disabled (spec&nbsp;04 §6). No sitekey is set, so this page loads no vendor
          script and makes no request. These are the only CAPTCHAs in the survey that judge{' '}
          <strong>behaviour</strong> — every self-hostable one here judges the answer or the CPU
          cost — which is exactly why running one is a decision rather than a default.
        </p>
        <p className="note">
          Enabling it needs a key in <code>.env</code> <em>and</em> a written authorisation naming
          this vendor, an N at or below the cap, and a fresh browser profile per trial. See{' '}
          <code>.claude/rules/13-research-ethics.md</code>.
        </p>
      </div>
    );
  }

  return (
    <div className="vendor-live">
      {config.kind === 'wiring-only' ? (
        <p className="warn">
          <strong>Test key — this measures nothing.</strong> The verdict is a constant decided by
          the vendor&rsquo;s documentation, not by the trial: hCaptcha&rsquo;s own docs say their
          test keys &ldquo;provide no anti-bot protection&rdquo;. This run is recorded as{' '}
          <code>wiring-only</code> and the report renders no rate for it (§6.2).
        </p>
      ) : (
        <p className="warn">
          <strong>Live vendor key.</strong> Interacting with this page sends traffic to{' '}
          {config.label}. Trials are capped, need a fresh browser profile each, and require a
          written authorisation naming this vendor.
        </p>
      )}
      <div ref={hostRef} className="vendor-host" />
      {!loaded ? <p className="note">loading the vendor widget…</p> : null}
    </div>
  );
}
