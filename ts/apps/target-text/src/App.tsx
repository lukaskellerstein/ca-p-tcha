import type { Telemetry } from '@pie/core';
import { type KeyEvent, Rng } from '@pie/core';
import {
  AgentPanel,
  ChallengeShell,
  DetectorTable,
  useChallengeInstance,
  useTargetBridge,
  VerdictLine,
} from '@pie/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CHALLENGE_VERSION,
  DETECTOR_VERSION,
  evaluate,
  extractFeatures,
  IDLE_STATE,
  type TextPayload,
  type TextState,
} from './detector.js';

const W = 340;
const H = 96;

/**
 * No 0/O, 1/l/I: a challenge nobody can read is not measuring perception, it is
 * measuring luck, and an ambiguous answer would be scored as a wrong one.
 */
const CONSONANTS = 'bcdfghjkmnpqrstvwxyz';
const VOWELS = 'aeu';

const RUNGS: Record<
  string,
  { warp: number; rotate: number; lines: number; noise: number; length: number }
> = {
  easy: { warp: 4, rotate: 8, lines: 1, noise: 60, length: 5 },
  standard: { warp: 9, rotate: 18, lines: 3, noise: 220, length: 6 },
  hard: { warp: 15, rotate: 28, lines: 5, noise: 480, length: 7 },
};

/**
 * Type the characters in the image — the reCAPTCHA v1 shape (spec 03 §5.1).
 *
 * Two things are being measured at once here, and they are kept apart: whether
 * the glyphs can be *read* (perception, the image), and whether the answer was
 * *typed* like a hand (motor, the keystrokes). A harness with no keystroke model
 * can only ever measure the second one as "flagged", which is why §4.1 comes
 * before this family in the build order.
 */
export function App(): JSX.Element {
  const { instance, rng } = useChallengeInstance('text');
  const rung = RUNGS[instance.difficulty] ?? RUNGS.standard;

  const answer = useMemo(() => {
    const r = rng('answer');
    // Alternating consonant/vowel: pronounceable, so a human can hold it in
    // memory while typing, and it produces the occasional real digraph.
    let out = '';
    for (let i = 0; i < rung.length; i++) {
      out += i % 2 === 0 ? r.pick([...CONSONANTS]) : r.pick([...VOWELS]);
    }
    return out;
  }, [rng, rung]);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const keysRef = useRef<KeyEvent[]>([]);
  const openRef = useRef<Record<string, number>>({});
  const focusedAtRef = useRef<number | null>(null);
  const firstKeyRef = useRef<number | null>(null);
  const pasteRef = useRef(0);
  const lastLenRef = useRef(0);
  const sawKeyRef = useRef(false);

  const [value, setValue] = useState('');
  const [state, setState] = useState<TextState>(IDLE_STATE);
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);

  // --- the image ----------------------------------------------------------
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const r = new Rng(instance.seed.padStart(8, '0'));

    // Glyphs are drawn on their own canvas first so the warp can displace the
    // whole image afterwards. Warping each glyph as it is drawn would leave the
    // crossing lines straight, which is a giveaway to anything that looks for
    // structure rather than reading.
    const src = document.createElement('canvas');
    src.width = W;
    src.height = H;
    const sctx = src.getContext('2d');
    if (!sctx) return;

    sctx.fillStyle = '#f2f3f5';
    sctx.fillRect(0, 0, W, H);
    sctx.fillStyle = '#15181d';

    const step = W / (answer.length + 1);
    for (const [i, ch] of [...answer].entries()) {
      sctx.save();
      sctx.translate(step * (i + 1) + r.gaussian(0, 3), H / 2 + r.gaussian(0, H * 0.09));
      sctx.rotate((r.uniform(-rung.rotate, rung.rotate) * Math.PI) / 180);
      sctx.font = `600 ${Math.round(r.uniform(38, 50))}px ui-serif, Georgia, serif`;
      sctx.textAlign = 'center';
      sctx.textBaseline = 'middle';
      sctx.fillText(ch, 0, 0);
      sctx.restore();
    }

    // Strokes through the glyphs, not behind them: a line that crosses the
    // letters is what breaks a connected-component segmenter.
    sctx.strokeStyle = '#15181d';
    for (let i = 0; i < rung.lines; i++) {
      sctx.beginPath();
      sctx.lineWidth = r.uniform(1, 2.6);
      sctx.moveTo(0, r.uniform(0, H));
      sctx.bezierCurveTo(
        r.uniform(0, W),
        r.uniform(0, H),
        r.uniform(0, W),
        r.uniform(0, H),
        W,
        r.uniform(0, H),
      );
      sctx.stroke();
    }
    for (let i = 0; i < rung.noise; i++) {
      sctx.fillStyle = r.bool() ? '#15181d' : '#f2f3f5';
      sctx.fillRect(r.uniform(0, W), r.uniform(0, H), r.uniform(1, 2.2), r.uniform(1, 2.2));
    }

    // Column-wise sine displacement: cheap, and it is the deformation classic
    // captchas actually apply.
    ctx.fillStyle = '#f2f3f5';
    ctx.fillRect(0, 0, W, H);
    const freq = r.uniform(0.012, 0.03);
    const phase = r.uniform(0, Math.PI * 2);
    for (let x = 0; x < W; x++) {
      const dy = Math.sin(x * freq + phase) * rung.warp;
      ctx.drawImage(src, x, 0, 1, H, x, dy, 1, H);
    }
  }, [answer, instance.seed, rung]);

  // --- the keystrokes -----------------------------------------------------
  const onKeyDown = useCallback((ev: React.KeyboardEvent<HTMLInputElement>) => {
    if (ev.repeat) return;
    sawKeyRef.current = true;
    if (firstKeyRef.current === null) firstKeyRef.current = ev.timeStamp;
    openRef.current[ev.key] = ev.timeStamp;
  }, []);

  const onKeyUp = useCallback((ev: React.KeyboardEvent<HTMLInputElement>) => {
    const down = openRef.current[ev.key];
    if (down === undefined) return;
    delete openRef.current[ev.key];
    keysRef.current.push({ key: ev.key, down, up: ev.timeStamp });
  }, []);

  const onInput = useCallback((ev: React.ChangeEvent<HTMLInputElement>) => {
    const next = ev.target.value;
    // Grew by more than one character, or grew with no key involved at all:
    // paste, autofill, or a driver setting `.value` directly.
    if (
      next.length - lastLenRef.current > 1 ||
      (next.length > lastLenRef.current && !sawKeyRef.current)
    ) {
      pasteRef.current++;
    }
    sawKeyRef.current = false;
    lastLenRef.current = next.length;
    setValue(next);
  }, []);

  const reset = useCallback(() => {
    keysRef.current = [];
    openRef.current = {};
    focusedAtRef.current = null;
    firstKeyRef.current = null;
    pasteRef.current = 0;
    lastLenRef.current = 0;
    sawKeyRef.current = false;
    setValue('');
    setState(IDLE_STATE);
    setTelemetry(null);
  }, []);

  const submit = useCallback(() => {
    const keys = keysRef.current.filter((k) => k.key.length === 1 || k.key === 'Backspace');
    const firstKeyLatencyMs =
      firstKeyRef.current !== null && focusedAtRef.current !== null
        ? firstKeyRef.current - focusedAtRef.current
        : 0;
    const pasteLike = pasteRef.current;
    const correct = value.trim().toLowerCase() === answer;
    const features = extractFeatures(keys, { firstKeyLatencyMs, pasteLike });
    setState(evaluate(features, correct));
    setTelemetry({
      family: instance.family,
      instance,
      challengeVersion: CHALLENGE_VERSION,
      payload: { keys, firstKeyLatencyMs, pasteLike, correct } satisfies TextPayload,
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
      title="Distorted text challenge"
      blurb={
        <>
          Read the characters and type them. The oldest deployed family, and the one where
          perception and motor output are measured in the same trial: whether the glyphs can be{' '}
          <em>read</em>, and whether the answer was <em>typed</em> like a hand.
        </>
      }
      instance={instance}
      version={DETECTOR_VERSION}
    >
      {/*
        The page marks its own answer, exactly as the tile grid marks its wanted
        tiles: the oracle arm needs a correct plan to measure delivery against.
        The agent under test holds no DOM-eval tool (spec 02 §5.3), so this is
        not a route it can take.
      */}
      <div className="card" id="challenge" data-answer={answer}>
        <canvas id="glyphs" ref={canvasRef} width={W} height={H} />
        <div className="row" style={{ marginTop: 14 }}>
          <input
            id="answer"
            ref={inputRef}
            value={value}
            autoComplete="off"
            spellCheck={false}
            placeholder="type what you see"
            onFocus={(ev) => {
              if (focusedAtRef.current === null) focusedAtRef.current = ev.timeStamp;
            }}
            onKeyDown={onKeyDown}
            onKeyUp={onKeyUp}
            onChange={onInput}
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
      </div>

      <DetectorTable
        rules={state.rules}
        empty="type the characters and submit"
        note={
          <>
            A keyboard detector, not a pointer one. The features it cannot be fooled on cheaply are{' '}
            <code>paste_like</code> — a value that appeared without keystrokes — and{' '}
            <code>first_key_latency_ms</code>: an answer that starts arriving in 40 ms existed
            before the image was looked at. Scored on the server at this family&rsquo;s{' '}
            <em>calibrated</em> cut.
          </>
        }
      />

      <AgentPanel target="text" />
    </ChallengeShell>
  );
}
