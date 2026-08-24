/**
 * recaptcha3 — a vendor-hosted CAPTCHA (spec 04 §6). **Disabled by default.**
 *
 * The page is a thin shell around `VendorChallenge`, which owns the one
 * property that matters here: with no sitekey configured it injects no script
 * and makes no request, so the disabled state sends nothing to anybody.
 *
 * Four near-identical apps rather than one parameterised page, because the
 * harness addresses a target by route and a run record names a family — and
 * pooling four vendors behind one route would make four measurements into one.
 */

import { AgentPanel, ChallengeShell, useChallengeInstance, useTargetBridge, VendorChallenge, type VendorConfig } from '@pie/ui';
import { useCallback, useEffect, useState } from 'react';

const VENDOR = 'recaptcha3' as const;

export function App(): JSX.Element {
  const { instance } = useChallengeInstance(VENDOR);
  const [config, setConfig] = useState<VendorConfig | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [verified, setVerified] = useState<boolean | null>(null);

  useEffect(() => {
    fetch('/api/vendor/config')
      .then((r) => r.json())
      .then((j) => setConfig(j[VENDOR] ?? null))
      .catch(() => setConfig(null));
  }, []);

  const onToken = useCallback((t: string) => {
    setToken(t);
    fetch('/api/vendor/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ vendor: VENDOR, token: t }),
    })
      .then((r) => r.json())
      .then((j) => setVerified(j.success === true))
      .catch(() => setVerified(null));
  }, []);

  const reset = useCallback(() => {
    setToken(null);
    setVerified(null);
  }, []);

  useTargetBridge({
    state: {
      verdict: verified === null ? 'undetermined' : verified ? 'pass' : 'fail',
      score: null,
      features: null,
      solved: verified === true,
      answered: token !== null,
      // Their flag, not ours — and we only ever see the outcome, never the
      // features behind it (spec 04 §7).
      flagged: verified === false,
    },
    reset,
    version: `vendor-${VENDOR}`,
    instance: { ...instance, reproducible: false },
    verdictSource: 'vendor',
  });

  return (
    <ChallengeShell
      title={config?.label ?? VENDOR}
      version={`vendor-${VENDOR}`}
      blurb={
        <>
          A <strong>vendor-hosted</strong> CAPTCHA — one of the only kind in this survey that
          actually judges behaviour. It ships <strong>disabled</strong>: running it sends traffic
          to a third party and needs a written authorisation naming this vendor
          (spec&nbsp;04 §6).
        </>
      }
      instance={instance}
    >
      <VendorChallenge vendor={VENDOR} config={config} onToken={onToken} />
      {verified !== null ? (
        <p className="note">vendor verdict: <strong>{verified ? 'pass' : 'fail'}</strong></p>
      ) : null}
      <AgentPanel target={VENDOR} />
    </ChallengeShell>
  );
}
