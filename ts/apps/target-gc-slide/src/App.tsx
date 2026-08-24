/**
 * GoCaptcha slide — a third-party challenge we did not write (spec 04 §5).
 *
 * The counterpart to our own `/puzzle`, and the reason this app exists is a
 * result rather than a plan: recalibrating `puzzle-1` to a measured 5%
 * false-positive rate turned it into a row that no longer catches even a
 * straight constant-velocity line (0/10 at the calibrated cut). Its Experiment
 * 03 numbers were an artefact of a threshold that happened to be paranoid.
 *
 * That is exactly the situation spec 04 §1 predicted, and the only way to tell
 * "a slide challenge cannot separate a motor model" from "our slide detector
 * was weak" is to measure one somebody else wrote. GoCaptcha 1.0.5,
 * Apache-2.0, self-hosted on :4720 with zero egress.
 *
 * ## What is theirs and what is ours
 *
 * Theirs: the challenge image, where the gap is, and the verdict — `check-data`
 * decides, with a hard-coded 4 px tolerance we do not control and did not
 * choose. Ours: the drag interaction, because a widget has to run in a page.
 *
 * ## Two behaviours their API has and ours does not
 *
 * - **The tolerance is 4 px**, tighter than our `/puzzle` at `standard` (±5 px).
 *   The two rates are not directly comparable without saying so.
 * - **A wrong answer burns the challenge.** Their `CheckData` sets the cached
 *   status to 2 on failure and every later attempt on that key returns false.
 *   So `reset()` fetches a *new* challenge rather than retrying the old one —
 *   a retry against a burned key would measure their cache, not their detector.
 */

import {
  AgentPanel,
  ChallengeShell,
  useChallengeInstance,
  useTargetBridge,
  VerdictLine,
} from '@pie/ui';
import { useCallback, useEffect, useRef, useState } from 'react';

/** Pinned, because a library update changes the detector under you (§8.6). */
const SERVICE_VERSION = 'go-captcha-service@1.0.5';
const CHALLENGE_ID = 'slide-default';

type Data = {
  captcha_key: string;
  master_image_base64: string;
  thumb_image_base64: string;
  master_width: number;
  master_height: number;
  thumb_width: number;
  thumb_height: number;
  /**
   * Where their server puts the piece — and, on this mode, the row the hole is
   * in. Measured against the live service: over five challenges, wherever a
   * template match located the true hole, `hole_y - display_y` was 0 or -1, and
   * those were exactly the submissions their server accepted. Submitting
   * `y = 0` failed 5/5.
   *
   * That is what makes a one-dimensional slider a fair interaction here: the
   * piece already starts in the correct row, so only `x` is unknown.
   */
  display_x: number;
  display_y: number;
};

type Phase = 'loading' | 'ready' | 'pass' | 'fail' | 'error';

export function App(): JSX.Element {
  const { instance } = useChallengeInstance('gc-slide');
  const [data, setData] = useState<Data | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [thumbX, setThumbX] = useState(0);
  const [nonce, setNonce] = useState(0);
  const draggingRef = useRef(false);
  const grabDxRef = useRef(0);
  const trackRef = useRef<HTMLDivElement | null>(null);

  // A fresh challenge per attempt — never a retry against a burned key.
  useEffect(() => {
    let alive = true;
    setPhase('loading');
    setThumbX(0);
    thumbXRef.current = 0;
    fetch(`/api/gocaptcha/get-data?id=${CHALLENGE_ID}`)
      .then((r) => r.json())
      .then((j) => {
        if (!alive) return;
        if (j.code !== 200) throw new Error(j.message ?? 'get-data failed');
        const d = j.data as Data;
        setData(d);
        // Their starting x, not 0: the piece is theirs to place, and starting
        // it elsewhere would change the gesture the detector sees.
        setThumbX(d.display_x);
        thumbXRef.current = d.display_x;
        setPhase('ready');
      })
      .catch(() => alive && setPhase('error'));
    return () => {
      alive = false;
    };
  }, [nonce]);

  const reset = useCallback(() => setNonce((n) => n + 1), []);

  const submit = useCallback(
    async (x: number, y: number) => {
      if (!data) return;
      const r = await fetch('/api/gocaptcha/check-data', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // `"x,y"`, two integers — read from `internal/logic/slide.go`, not
        // guessed. The thumb's y never moves on this mode, so it is the
        // challenge's own thumb origin, `display_y`. Sending 0 instead made
        // every attempt fail on the y comparison whatever x it found, which is
        // a challenge nobody could pass rather than a hard one.
        body: JSON.stringify({
          id: CHALLENGE_ID,
          captchaKey: data.captcha_key,
          value: `${Math.round(x)},${Math.round(y)}`,
        }),
      });
      const j = await r.json();
      setPhase(j?.data === 'ok' ? 'pass' : 'fail');
    },
    [data],
  );

  // Registered ONCE, reading through refs.
  //
  // The obvious version lists `thumbX` in the dependency array, and it drops
  // pointer events: React tears the listeners down and re-adds them on every
  // state change, so moves that arrive mid-swap are lost. Measured against the
  // live service, a 120 px drag registered as 6 px and the release never
  // submitted — which looks exactly like a widget that ignores the mouse.
  const thumbXRef = useRef(0);
  const dataRef = useRef<Data | null>(null);
  dataRef.current = data;
  const submitRef = useRef(submit);
  submitRef.current = submit;

  useEffect(() => {
    const onMove = (ev: PointerEvent) => {
      const d = dataRef.current;
      if (!draggingRef.current || !trackRef.current || !d) return;
      const left = trackRef.current.getBoundingClientRect().left;
      const max = d.master_width - d.thumb_width;
      const x = Math.max(0, Math.min(max, ev.clientX - left - grabDxRef.current));
      thumbXRef.current = x;
      setThumbX(x);
    };
    const onUp = () => {
      if (!draggingRef.current || !dataRef.current) return;
      draggingRef.current = false;
      void submitRef.current(thumbXRef.current, dataRef.current.display_y);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, []);

  useTargetBridge({
    state: {
      verdict: phase === 'pass' ? 'pass' : phase === 'fail' ? 'fail' : 'undetermined',
      // Their detector publishes a decision, not a feature vector (§7).
      score: null,
      features: null,
      solved: phase === 'pass',
      answered: phase === 'pass',
      // We do not have their flag. `answered` and `flagged` are the same event
      // for this family, and pretending otherwise would invent a column.
      flagged: false,
    },
    reset,
    version: SERVICE_VERSION,
    // Their generator, so we cannot regenerate the instance from a seed. The
    // captcha_key identifies it; `reproducible: false` stops a run record
    // claiming a replayability it does not have (§7).
    instance: { ...instance, seed: data?.captcha_key ?? instance.seed, reproducible: false },
    verdictSource: 'thirdparty-local',
    telemetry: {
      family: 'gc-slide',
      instance: {
        family: 'gc-slide',
        seed: data?.captcha_key ?? '',
        difficulty: instance.difficulty,
      },
      challengeVersion: SERVICE_VERSION,
      payload: { releaseX: thumbX, solved: phase === 'pass' },
    },
  });

  return (
    <ChallengeShell
      title="GoCaptcha slide (third party)"
      version={SERVICE_VERSION}
      blurb={
        <>
          A slide challenge <strong>we did not write</strong> — GoCaptcha 1.0.5 (Apache-2.0),
          self-hosted, zero egress. It is the counterpart to <code>/puzzle</code>, whose own
          detector stopped catching the negative control once it was calibrated. Their tolerance is{' '}
          <strong>4&nbsp;px</strong> and a wrong answer burns the challenge.
        </>
      }
      instance={instance}
    >
      {data ? (
        <div className="gc-stage" ref={trackRef} style={{ width: data.master_width }}>
          <img src={data.master_image_base64} alt="" width={data.master_width} draggable={false} />
          <img
            className="gc-thumb"
            src={data.thumb_image_base64}
            alt=""
            width={data.thumb_width}
            // An <img> is draggable by default, and a native image drag
            // SUPPRESSES pointer events: measured, a 10-step drag delivered 2
            // pointermoves and no pointerup, against 11 on a target with no
            // images. The widget looked like it ignored the mouse.
            draggable={false}
            style={{ left: thumbX, top: data.display_y }}
            onPointerDown={(ev) => {
              if (phase !== 'ready') return;
              draggingRef.current = true;
              grabDxRef.current = ev.clientX - ev.currentTarget.getBoundingClientRect().left;
            }}
          />
        </div>
      ) : (
        <p className="note">{phase === 'error' ? 'the service is not running' : 'loading…'}</p>
      )}

      <VerdictLine
        verdict={phase === 'pass' ? 'pass' : phase === 'fail' ? 'fail' : 'undetermined'}
        score={null}
        answered={phase === 'pass'}
        flagged={false}
      />
      <p className="note">
        {phase === 'error'
          ? 'start it with services/gocaptcha/start.sh'
          : `release x = ${Math.round(thumbX)} · their tolerance ±4 px`}
      </p>

      <AgentPanel target="gc-slide" />
    </ChallengeShell>
  );
}
