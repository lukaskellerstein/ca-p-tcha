import { useCallback, useEffect, useRef, useState } from 'react';
import type { RawTrace } from '@pie/core';
import type { SurfaceProps } from './DragSurface.js';

const COLS = 4;
const ROWS = 3;
const TILE_COUNT = COLS * ROWS;

/**
 * An approach shorter than this is the pointer already sitting on the tile, and
 * a "gesture" with no travel tells the fitter nothing about how a hand moves.
 */
const MIN_SAMPLES = 8;

/** Pick a tile that is not the one the pointer is already on. */
function nextTarget(current: number | null): number {
  // Not a seeded draw on purpose: which tile a *human* is asked to click is UI,
  // not generated motion, so it is outside the §7 reproducibility contract.
  let n = Math.floor(Math.random() * TILE_COUNT);
  if (current !== null && n === current) n = (n + 1) % TILE_COUNT;
  return n;
}

/**
 * The `click` surface — approach a tile and press it, the gesture
 * `apps/target-tiles` needs.
 *
 * A click profile is not a drag profile with the button held down: what it
 * describes is the *approach*, the ballistic move onto a small target and the
 * correction at the end of it, plus how long the button stays down. So
 * recording starts the moment a new target is lit — before the hand begins to
 * move — and stops on the pointerup that lands on it. Leading idle time is
 * trimmed by the analyser's own moving window, so waiting a moment before
 * moving does not pollute the trace.
 *
 * Until this existed there was no way to capture a click at all, and
 * `apps/target-tiles` was being driven from a drag-fitted profile.
 */
export function ClickSurface({ onTrace, onReject }: SurfaceProps): JSX.Element {
  const [target, setTarget] = useState<number>(() => nextTarget(null));
  const armedRef = useRef(false);

  /** Arm the recorder for the approach to `target`. */
  const arm = useCallback(() => {
    window.__pie_recorder?.start({ gesture: 'click' });
    armedRef.current = true;
  }, []);

  useEffect(() => {
    arm();
  }, [arm, target]);

  const onTileUp = useCallback(
    (index: number) => {
      if (!armedRef.current) return;
      armedRef.current = false;
      const trace = window.__pie_recorder?.stop() as RawTrace | undefined;

      if (index !== target) {
        onReject(`discarded: clicked tile ${index + 1}, target was ${target + 1}`);
        setTarget((t) => nextTarget(t));
        return;
      }
      if (!trace || trace.samples.length < MIN_SAMPLES) {
        onReject(`discarded: only ${trace?.samples.length ?? 0} samples in the approach`);
        setTarget((t) => nextTarget(t));
        return;
      }
      onTrace(trace);
      setTarget((t) => nextTarget(t));
    },
    [target, onTrace, onReject],
  );

  return (
    <div id="grid" style={{ gridTemplateColumns: `repeat(${COLS}, 1fr)` }}>
      {Array.from({ length: TILE_COUNT }, (_, i) => (
        <button
          key={i}
          type="button"
          className={`tile${i === target ? ' target' : ''}`}
          onPointerUp={() => onTileUp(i)}
        >
          {i + 1}
        </button>
      ))}
    </div>
  );
}

export { ROWS, COLS };
