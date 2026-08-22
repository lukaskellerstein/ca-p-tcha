import { useCallback, useEffect, useRef, useState } from 'react';
import type { RawTrace } from '@pie/core';

const HANDLE_INSET = 5;
const ZONE_W = 70;

/** Fewer samples than this is a twitch, not a gesture the fitter can use. */
const MIN_SAMPLES = 12;

export type SurfaceProps = {
  /** Called once per accepted gesture. */
  onTrace: (trace: RawTrace) => void;
  /** Called when a gesture was rejected, with the reason to show the user. */
  onReject: (reason: string) => void;
};

/**
 * The `drag` surface — one slider pull, the gesture `apps/target-slider` needs.
 *
 * Recording starts on pointerdown and stops on pointerup, so the trace is the
 * drag and nothing else.
 */
export function DragSurface({ onTrace, onReject }: SurfaceProps): JSX.Element {
  const trackRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const grabDxRef = useRef(0);
  const [left, setLeft] = useState(HANDLE_INSET);

  const maxX = useCallback(() => {
    const track = trackRef.current;
    const handle = handleRef.current;
    if (!track || !handle) return 0;
    return track.clientWidth - handle.offsetWidth - HANDLE_INSET;
  }, []);

  const onPointerDown = useCallback((ev: React.PointerEvent<HTMLDivElement>) => {
    if (ev.button !== 0) return;
    const handle = handleRef.current;
    if (!handle) return;
    draggingRef.current = true;
    grabDxRef.current = ev.clientX - handle.getBoundingClientRect().left;
    handle.setPointerCapture?.(ev.pointerId);
    window.__pie_recorder?.start({ gesture: 'drag' });
  }, []);

  useEffect(() => {
    const onMove = (ev: PointerEvent) => {
      if (!draggingRef.current) return;
      const track = trackRef.current;
      if (!track) return;
      const x = ev.clientX - track.getBoundingClientRect().left - grabDxRef.current;
      setLeft(Math.max(HANDLE_INSET, Math.min(maxX(), x)));
    };
    const onUp = () => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      const trace = window.__pie_recorder?.stop() as RawTrace | undefined;
      const handle = handleRef.current;
      const reached = !!handle && handle.offsetLeft >= maxX() - ZONE_W;
      setLeft(HANDLE_INSET);
      if (!trace) return;
      if (!reached) {
        onReject('discarded: did not reach the zone');
        return;
      }
      if (trace.samples.length < MIN_SAMPLES) {
        onReject(`discarded: only ${trace.samples.length} samples`);
        return;
      }
      onTrace(trace);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [maxX, onTrace, onReject]);

  return (
    <div ref={trackRef} id="track">
      <div id="zone" />
      <div ref={handleRef} id="handle" style={{ left: `${left}px` }} onPointerDown={onPointerDown}>
        &rsaquo;
      </div>
    </div>
  );
}
