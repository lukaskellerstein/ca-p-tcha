/**
 * The chrome every challenge page wears (spec 03 §3).
 *
 * Eleven pages need a title, a verdict line, a feature table and a footer
 * saying which instance is on screen. None of that is a detector — it renders
 * whatever rows the page hands it and computes nothing — so sharing it is
 * exactly what §3.4 permits, and it keeps eleven copies of a `<table>` from
 * drifting into eleven slightly different ideas of how to show a penalty.
 *
 * What is NOT here, and must never move here: feature definitions, weights,
 * thresholds, the score function. Those live in each app's own `detector.ts`,
 * because two targets behind one detector is one target measured twice.
 */

import type { ReactNode } from 'react';
import type { ChallengeInstance } from './instance.js';

export type DetectorRule = {
  name: string;
  explain: string;
  value: number;
  weight: number;
  penalty: number;
};

export function ChallengeShell({
  title,
  blurb,
  instance,
  version,
  children,
}: {
  title: string;
  blurb: ReactNode;
  instance: ChallengeInstance;
  version: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <main>
      <h1>{title}</h1>
      <p className="sub">{blurb}</p>
      {children}
      <p className="note" style={{ marginTop: 18 }}>
        instance <code>{instance.family}</code> &middot; seed{' '}
        <code>{instance.seed}</code> &middot; difficulty <code>{instance.difficulty}</code>{' '}
        &middot; detector <code>{version}</code>
        <br />
        Every instance is drawn from that seed, so this exact challenge replays with{' '}
        <code>?seed={instance.seed}&amp;difficulty={instance.difficulty}</code> — which is what
        makes a flagged trial reproducible rather than an anecdote.
      </p>
    </main>
  );
}

/** The pass/fail line, with the raw score beside it — the score is the informative half. */
export function VerdictLine({
  verdict,
  score,
  answered,
  flagged,
}: {
  verdict: string;
  score: number | null;
  answered?: boolean;
  flagged?: boolean;
}): JSX.Element {
  return (
    <p style={{ margin: '16px 0 0' }}>
      Verdict: <strong className={verdict}>{verdict}</strong>
      &nbsp;&middot;&nbsp; bot score:{' '}
      <span className="mono">{score === null ? '—' : score.toFixed(3)}</span>
      {answered !== undefined && (
        <>
          &nbsp;&middot;&nbsp; answered:{' '}
          <span className={answered ? 'ok' : 'bad'}>{String(answered)}</span>
        </>
      )}
      {flagged !== undefined && (
        <>
          &nbsp;&middot;&nbsp; flagged:{' '}
          <span className={flagged ? 'bad' : 'ok'}>{String(flagged)}</span>
        </>
      )}
    </p>
  );
}

/**
 * The detector's own view of what it saw.
 *
 * Showing the *rules* rather than only the score is deliberate: a challenge that
 * says "0.62, rejected" teaches nobody anything, and this repo's whole argument
 * is about which features carry information.
 */
export function DetectorTable({
  rules,
  empty,
  note,
}: {
  rules: readonly DetectorRule[];
  empty: ReactNode;
  note?: ReactNode;
}): JSX.Element {
  return (
    <div className="card">
      <h2>Detector features</h2>
      <table>
        <thead>
          <tr>
            <th>feature</th>
            <th className="num">value</th>
            <th className="num">penalty</th>
          </tr>
        </thead>
        <tbody>
          {rules.length === 0 ? (
            <tr>
              <td colSpan={3} className="note">
                {empty}
              </td>
            </tr>
          ) : (
            rules.map((r) => (
              <tr key={r.name}>
                <td>
                  {r.name}
                  <br />
                  <span className="note">{r.explain}</span>
                </td>
                <td className="num">{Number.isFinite(r.value) ? r.value.toFixed(3) : '—'}</td>
                <td className={`num${r.penalty > 0.01 ? ' bad' : ''}`}>
                  {r.penalty > 0.01 ? `+${(r.weight * r.penalty).toFixed(2)}` : '0'}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
      {note && (
        <p className="note" style={{ marginTop: 14 }}>
          {note}
        </p>
      )}
    </div>
  );
}
