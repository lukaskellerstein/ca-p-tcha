/**
 * The GoCaptcha client, shared by the `/gc-*` targets (spec 04 §5).
 *
 * Shared plumbing, not a shared detector. Spec 03 §3.4 forbids two challenges
 * behind one detector because that makes two measurements into one — but there
 * is no detector of ours here at all. GoCaptcha decides, on its own server, and
 * these four modes genuinely *are* one detector: they are one product, and the
 * report marks their rows correlated by construction (spec 04 §5.3).
 *
 * What is shared is fetching a challenge and posting an answer. Each mode's
 * interaction — drag, rotate, click — stays in its own app, because that is the
 * part a person actually does.
 *
 * ## None of this is behavioural
 *
 * Read at source level: every mode's verdict is pure geometry.
 *
 *   slide / drag   `Validate(sx, sy, dx, dy, 4)` — a bounding-box compare
 *   rotate         `Validate(angle, dAngle, pad)` — angle + offset ≈ 360
 *   click          per-dot bounding boxes
 *
 * And the API makes it structural rather than incidental: the browser sends
 * `{ id, captchaKey, value }` and nothing else. There is no channel through
 * which timing or trajectory could reach the server, so no motion is judged
 * even in principle. `CHALLENGE_SIGNALS` in `@pie/core` is what puts that on
 * the page, so nobody compares these rates with ours by mistake.
 */

import { useCallback, useEffect, useState } from 'react';

/** What `get-data` returns. Optional fields appear only on some modes. */
export type GoCaptchaData = {
  captcha_key: string;
  master_image_base64: string;
  thumb_image_base64: string;
  master_width: number;
  master_height: number;
  thumb_width: number;
  thumb_height: number;
  /** rotate only — the thumb is square and this is its side. */
  thumb_size?: number;
  /** drag only — where the piece starts. */
  display_x?: number;
  display_y?: number;
};

export type GoCaptchaPhase = 'loading' | 'ready' | 'pass' | 'fail' | 'error';

/**
 * One attempt against one GoCaptcha mode.
 *
 * A fresh challenge per attempt, never a retry: their `CheckData` sets the
 * cached status to 2 on a wrong answer and every later attempt on that key
 * returns false. Retrying a burned key would measure their cache, not their
 * challenge.
 */
export function useGoCaptcha(challengeId: string): {
  data: GoCaptchaData | null;
  phase: GoCaptchaPhase;
  submit: (value: string) => Promise<void>;
  reset: () => void;
} {
  const [data, setData] = useState<GoCaptchaData | null>(null);
  const [phase, setPhase] = useState<GoCaptchaPhase>('loading');
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let alive = true;
    setPhase('loading');
    setData(null);
    fetch(`/api/gocaptcha/get-data?id=${encodeURIComponent(challengeId)}`)
      .then((r) => r.json())
      .then((j) => {
        if (!alive) return;
        if (j.code !== 200) throw new Error(j.message ?? 'get-data failed');
        setData(j.data as GoCaptchaData);
        setPhase('ready');
      })
      .catch(() => {
        if (alive) setPhase('error');
      });
    return () => {
      alive = false;
    };
  }, [challengeId, nonce]);

  const submit = useCallback(
    async (value: string) => {
      if (!data) return;
      try {
        const r = await fetch('/api/gocaptcha/check-data', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: challengeId, captchaKey: data.captcha_key, value }),
        });
        const j = await r.json();
        setPhase(j?.data === 'ok' ? 'pass' : 'fail');
      } catch {
        setPhase('error');
      }
    },
    [challengeId, data],
  );

  const reset = useCallback(() => setNonce((n) => n + 1), []);
  return { data, phase, submit, reset };
}
