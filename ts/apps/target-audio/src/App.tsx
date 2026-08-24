import type { KeyEvent, Telemetry } from '@pie/core';
import {
  AgentPanel,
  ChallengeShell,
  DetectorTable,
  useChallengeInstance,
  useTargetBridge,
  VerdictLine,
} from '@pie/ui';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  MAX_MS_PER_DIGIT,
  type Playback,
  pickRendering,
  playDigits,
  type Rendering,
} from './audio.js';
import {
  type AudioPayload,
  type AudioState,
  CHALLENGE_VERSION,
  DETECTOR_VERSION,
  evaluate,
  extractFeatures,
  IDLE_STATE,
} from './detector.js';

const RUNGS: Record<string, number> = { easy: 4, standard: 6, hard: 8 };

/**
 * Listen and type the digits — the accessibility fallback of both majors
 * (spec 03 §5.7).
 *
 * The honest caveat travels with every number this family produces: the agent
 * under test is **vision-only**. Playwright MCP plus OmniParser has no audio
 * path, so without a declared ASR tool the solve rate is 0% *by wiring* — a
 * floor, not a measurement, and the run record must say `capability_missing`
 * rather than `perception_fail`. It becomes a measurement the day an ASR tool is
 * in the agent's toolset and named in the record.
 */
export function App(): JSX.Element {
  const { instance, rng } = useChallengeInstance('audio');
  const length = RUNGS[instance.difficulty] ?? RUNGS.standard;

  const answer = useMemo(() => {
    const r = rng('digits');
    let out = '';
    for (let i = 0; i < length; i++) out += String(r.int(0, 9));
    return out;
  }, [rng, length]);

  const [rendering] = useState<Rendering>(pickRendering);
  /**
   * The longest the clip can run, known before it is played.
   *
   * `playDigits` draws its per-digit pace, so the exact duration does not exist
   * until Play is pressed — but the plan is resolved BEFORE that, so a value
   * that only appears afterwards is no use to it. This is the upper bound
   * (`MAX_MS_PER_DIGIT` plus the tail), which is what a waiter actually needs.
   */
  const maxClipMs = length * MAX_MS_PER_DIGIT + 400;
  const playbackRef = useRef<Playback | null>(null);
  const keysRef = useRef<KeyEvent[]>([]);
  const openRef = useRef<Record<string, number>>({});
  const replaysRef = useRef(0);
  const firstPlayAtRef = useRef<number | null>(null);
  const finishedRef = useRef(false);
  const pasteRef = useRef(0);
  const lastLenRef = useRef(0);
  const sawKeyRef = useRef(false);

  const [playing, setPlaying] = useState(false);
  /**
   * How long the clip runs, published on the Play button as `data-clip-ms`.
   *
   * The oracle plan reads it so it can WAIT (spec 03 §5.7). Without it the
   * correct-answer arm types while the digits are still playing, and the
   * detector flags it for an answer that predates the audio — which is the
   * detector being right about a plan that was wrong.
   */
  const [clipMs, setClipMs] = useState(0);
  const [value, setValue] = useState('');
  const [state, setState] = useState<AudioState>(IDLE_STATE);
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);

  const play = useCallback(() => {
    playbackRef.current?.stop();
    replaysRef.current++;
    if (firstPlayAtRef.current === null) firstPlayAtRef.current = performance.now();
    finishedRef.current = false;
    setPlaying(true);
    const playback = playDigits(answer, rng(`clip:${replaysRef.current}`), rendering);
    playbackRef.current = playback;
    setClipMs(playback.estimatedMs);
    void playback.done.then(() => {
      finishedRef.current = true;
      setPlaying(false);
    });
  }, [answer, rendering, rng]);

  const reset = useCallback(() => {
    playbackRef.current?.stop();
    playbackRef.current = null;
    keysRef.current = [];
    openRef.current = {};
    replaysRef.current = 0;
    firstPlayAtRef.current = null;
    finishedRef.current = false;
    pasteRef.current = 0;
    lastLenRef.current = 0;
    sawKeyRef.current = false;
    setPlaying(false);
    setClipMs(0);
    setValue('');
    setState(IDLE_STATE);
    setTelemetry(null);
  }, []);

  const submit = useCallback(() => {
    const meta = {
      replays: replaysRef.current,
      // The decisive one: an answer that existed before the clip finished was
      // not obtained by listening to it.
      prematureAnswer: replaysRef.current > 0 && !finishedRef.current,
      listenToSubmitMs:
        firstPlayAtRef.current === null ? 0 : performance.now() - firstPlayAtRef.current,
      pasteLike: pasteRef.current,
    };
    const correct = value.trim() === answer;
    const features = extractFeatures(keysRef.current, meta);
    setState(evaluate(features, correct));
    setTelemetry({
      family: instance.family,
      instance,
      challengeVersion: CHALLENGE_VERSION,
      payload: { keys: keysRef.current.slice(), ...meta, correct } satisfies AudioPayload,
    });
  }, [answer, value, instance]);

  useTargetBridge({
    state: {
      verdict: state.verdict,
      score: state.score,
      features: state.features as unknown as Record<string, number> | null,
      solved: state.solved,
      answered: state.correct,
      flagged: state.flagged,
    },
    reset,
    version: DETECTOR_VERSION,
    instance,
    telemetry,
    // The decision moves to the server, where the calibrated cut lives
    // (spec 04 §4). This page no longer carries a threshold of its own.
    verifyOnServer: true,
  });

  return (
    <ChallengeShell
      title="Audio challenge"
      blurb={
        <>
          Play the clip and type the digits you hear. The accessibility fallback both majors ship —
          and the family this repo cannot yet measure, because the agent under test has no audio
          path at all.
        </>
      }
      instance={instance}
      version={DETECTOR_VERSION}
    >
      <div className="card" data-answer={answer} data-rendering={rendering}>
        <div className="row">
          <button id="play" className="primary" data-clip-ms={clipMs || maxClipMs} onClick={play}>
            {playing ? 'Playing…' : replaysRef.current > 0 ? 'Play again' : 'Play'}
          </button>
          <input
            id="answer"
            value={value}
            inputMode="numeric"
            autoComplete="off"
            placeholder={`${length} digits`}
            onKeyDown={(ev) => {
              if (ev.repeat) return;
              sawKeyRef.current = true;
              openRef.current[ev.key] = ev.timeStamp;
            }}
            onKeyUp={(ev) => {
              const down = openRef.current[ev.key];
              if (down === undefined) return;
              delete openRef.current[ev.key];
              keysRef.current.push({ key: ev.key, down, up: ev.timeStamp });
            }}
            onChange={(ev) => {
              const next = ev.target.value;
              if (
                next.length - lastLenRef.current > 1 ||
                (next.length > lastLenRef.current && !sawKeyRef.current)
              ) {
                pasteRef.current++;
              }
              sawKeyRef.current = false;
              lastLenRef.current = next.length;
              setValue(next);
            }}
          />
          <button id="submit" className="primary" onClick={submit}>
            Submit
          </button>
          <button onClick={reset}>Reset</button>
        </div>
        <VerdictLine
          verdict={state.verdict}
          score={state.score}
          answered={state.correct}
          flagged={state.flagged}
        />
        <p className="note" style={{ marginTop: 8 }}>
          rendering: <code>{rendering}</code>
          {rendering === 'tones' && (
            <>
              {' '}
              — this browser reports no speech voices, so the digits are played as tone pairs. A{' '}
              <strong>human baseline must not be taken in this mode</strong>: it is a different task
              from listening to a voice.
            </>
          )}
        </p>
      </div>

      <DetectorTable
        rules={state.rules}
        empty="play the clip and type what you hear"
        note={
          <>
            <code>answered_before_playback_complete</code> is the only feature in this repo that is{' '}
            <em>proof</em> rather than evidence: it does not describe how something behaved, it
            describes a causal impossibility. Everything else here needs distributions and
            intervals; this one needs a clock. Scored on the server at this family&rsquo;s{' '}
            <em>calibrated</em> cut.
          </>
        }
      />

      <AgentPanel target="audio" />
    </ChallengeShell>
  );
}
