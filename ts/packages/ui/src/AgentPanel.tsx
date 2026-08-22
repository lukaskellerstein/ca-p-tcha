import { useCallback, useEffect, useState } from 'react';

/**
 * The "run it via an agent" panel on a challenge page.
 *
 * Two things about this component are deliberate and load-bearing.
 *
 * First, it holds no harness code. It cannot: `apps/*` may not import
 * `@pie/lab`, and lint enforces that. Everything below is a `fetch` to the dev
 * server, so the challenge bundle stays free of the thing measuring it.
 *
 * Second, it renders nothing at all unless `/api/capabilities` says the run
 * endpoint is live — and the lab and both e2e suites start that server with
 * `PIE_CONTROL=0`. So during a measured run this panel does not exist on the
 * page, and the target an agent meets is the plain challenge.
 *
 * What the buttons do is deliver the *oracle* plan — the known-correct answer —
 * through one of the three arms. Perception is not involved, so a result here is
 * a statement about motion and nothing else. It is never a solve rate.
 */

type ArmInfo = { id: string; label: string; blurb: string };

declare global {
  interface Window {
    /** Set below; how the control server finds *this* tab over CDP. */
    __pie_client_id?: string;
  }
}

/**
 * A per-tab id, published on `window` and sent with every run request.
 *
 * This is what lets the agent drive the page you are already looking at rather
 * than a fresh one: the control server walks the CDP browser's open pages,
 * evaluates `window.__pie_client_id` on each, and takes the one that matches.
 * A URL is not enough to identify a tab — two tabs on the same challenge are
 * ordinary — and CDP target ids are not visible from inside the page.
 */
const CLIENT_ID = `pie-${crypto.randomUUID()}`;

type RunResult = {
  arm: string;
  solved: boolean;
  answered: boolean | null;
  flagged: boolean | null;
  verdict: string;
  score: number | null;
  seed: string;
  browser: string;
  page: 'attached' | 'new-tab';
  elapsedMs: number;
  gestures: { label: string; delivered: number; intended: number }[];
  /**
   * Did the gesture that arrived match the gesture that was sent (§8.2)?
   *
   * `null` when nothing could be checked. It matters on this screen because a
   * gesture distorted in transit and a gesture that genuinely looked robotic
   * produce the same word — "flagged" — and only one of them is about the
   * motion model.
   */
  deliveryOk?: boolean | null;
  delivery?: { label: string; within_tolerance: boolean }[];
};

type State =
  | { phase: 'idle' }
  | { phase: 'running'; arm: string }
  | { phase: 'done'; result: RunResult }
  | { phase: 'error'; message: string };

export function AgentPanel({ target }: { target: string }): JSX.Element | null {
  const [arms, setArms] = useState<ArmInfo[] | null>(null);
  const [state, setState] = useState<State>({ phase: 'idle' });

  useEffect(() => {
    window.__pie_client_id = CLIENT_ID;
  }, []);

  useEffect(() => {
    let live = true;
    fetch('/api/capabilities')
      .then((r) => (r.ok ? r.json() : null))
      .then((c: { run?: boolean; arms?: ArmInfo[] } | null) => {
        if (live && c?.run && c.arms?.length) setArms(c.arms);
      })
      .catch(() => {
        // No control server (a plain `vite dev`, or a measured run). Correct
        // outcome: the panel stays absent rather than showing dead buttons.
      });
    return () => {
      live = false;
    };
  }, []);

  const run = useCallback(
    (arm: string) => {
      setState({ phase: 'running', arm });
      fetch('/api/run', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ arm, target, clientId: CLIENT_ID }),
      })
        .then(async (r) => {
          const body = await r.json();
          if (!r.ok) throw new Error(body?.error ?? `HTTP ${r.status}`);
          setState({ phase: 'done', result: body as RunResult });
        })
        .catch((err: unknown) => {
          setState({
            phase: 'error',
            message: err instanceof Error ? err.message : String(err),
          });
        });
    },
    [target],
  );

  if (!arms) return null;
  const busy = state.phase === 'running';

  return (
    <div className="card agentpanel">
      <h2>Run it via an agent</h2>
      <p className="note">
        Delivers the <strong>correct</strong> answer through one of the three arms. Started
        with <code>npm run serve -- --with-cdp</code> it drives <em>this</em> tab, so the
        pointer moves in front of you; otherwise it opens a window of its own. This measures
        how the pointer moved, not whether anything could work out the answer — perception is
        bypassed, so nothing here is a solve rate. The measured run is{' '}
        <code>py/run_experiment.py</code>.
      </p>

      <div className="row">
        {arms.map((a) => (
          <button key={a.id} onClick={() => run(a.id)} disabled={busy} title={a.blurb}>
            {busy && state.arm === a.id ? 'Running…' : a.label}
          </button>
        ))}
      </div>

      {state.phase === 'running' && (
        <p className="note" style={{ marginTop: 10 }}>
          Delivering — watch the pointer. If this tab is not CDP-reachable a separate window
          opens instead, which takes a few seconds the first time.
        </p>
      )}

      {state.phase === 'error' && (
        <p className="bad" style={{ marginTop: 10 }}>
          {state.message}
        </p>
      )}

      {state.phase === 'done' && (
        <div style={{ marginTop: 12 }}>
          <table>
            <tbody>
              <tr>
                <td>arm</td>
                <td className="num mono">{state.result.arm}</td>
              </tr>
              <tr>
                <td>
                  answered
                  <br />
                  <span className="note">the right answer, however it moved</span>
                </td>
                <td
                  className={`num ${
                    state.result.answered === null ? '' : state.result.answered ? 'ok' : 'bad'
                  }`}
                >
                  {state.result.answered === null ? 'not reported' : String(state.result.answered)}
                </td>
              </tr>
              <tr>
                <td>
                  flagged
                  <br />
                  <span className="note">the motion looked automated</span>
                </td>
                <td
                  className={`num ${
                    state.result.flagged === null ? '' : state.result.flagged ? 'bad' : 'ok'
                  }`}
                >
                  {state.result.flagged === null ? 'not reported' : String(state.result.flagged)}
                </td>
              </tr>
              <tr>
                <td>
                  solved
                  <br />
                  <span className="note">the challenge&rsquo;s own bottom line</span>
                </td>
                <td className={`num ${state.result.solved ? 'ok' : 'bad'}`}>
                  {String(state.result.solved)}
                </td>
              </tr>
              <tr>
                <td>verdict</td>
                <td
                  className={`num mono ${state.result.verdict === 'undetermined' ? 'warn' : ''}`}
                >
                  {state.result.verdict}
                </td>
              </tr>
              <tr>
                <td>detector score</td>
                <td className="num mono">
                  {state.result.score === null ? '—' : state.result.score.toFixed(3)}
                </td>
              </tr>
              <tr>
                <td>
                  samples seen
                  <br />
                  <span className="note">pointer events the page observed</span>
                </td>
                <td className="num mono">
                  {state.result.gestures.reduce((n, g) => n + g.delivered, 0)}
                </td>
              </tr>
              <tr>
                <td>
                  delivery
                  <br />
                  <span className="note">the gesture that arrived matched the one sent</span>
                </td>
                <td
                  className={`num mono ${
                    state.result.deliveryOk == null
                      ? 'warn'
                      : state.result.deliveryOk
                        ? 'ok'
                        : 'bad'
                  }`}
                >
                  {state.result.deliveryOk == null
                    ? 'not checked'
                    : state.result.deliveryOk
                      ? 'within tolerance'
                      : `${
                          state.result.delivery?.filter((d) => !d.within_tolerance).length ?? '?'
                        } of ${state.result.delivery?.length ?? '?'} distorted`}
                </td>
              </tr>
              <tr>
                <td>seed</td>
                <td className="num mono" style={{ fontSize: 11 }}>
                  {state.result.seed}
                </td>
              </tr>
              <tr>
                <td>
                  ran in
                  <br />
                  <span className="note">
                    {state.result.page === 'attached'
                      ? 'this tab — the gesture you just watched'
                      : 'a separate window (this tab is not CDP-reachable)'}
                  </span>
                </td>
                <td className="num mono">
                  {state.result.page} / {state.result.browser}
                </td>
              </tr>
            </tbody>
          </table>
          <p className="note" style={{ marginTop: 8 }}>
            {state.result.arm === 'robotic-line' && state.result.flagged === false && (
              <strong className="bad">
                The negative control was NOT flagged. A straight line at constant velocity
                must be caught — until it is, no other number from this detector means
                anything.{' '}
              </strong>
            )}
            {state.result.page === 'new-tab' && (
              <>
                This ran somewhere you may not be able to see — this tab has no DevTools
                endpoint, so the gesture went to a page of its own. To watch it happen here,
                start the server with <code>npm run serve -- --with-cdp</code> and open this
                challenge in the browser it launches.{' '}
              </>
            )}
            {state.result.deliveryOk === false && (
              <strong className="bad">
                A gesture arrived distorted — peak velocity or duration outside §8.2&rsquo;s
                tolerance. Read the verdict below with that in mind: what the detector scored
                is not quite what the engine sent, so a flag here may be about the transport
                rather than about the motion model.{' '}
              </strong>
            )}
            {state.result.verdict === 'undetermined' && (
              <strong className="bad">
                The detector could not score this gesture — too few pointer events to extract
                features. Note what that means: <code>flagged</code> reads{' '}
                <code>false</code> because nothing was judged, not because the motion looked
                human. A detector that treats &ldquo;no data&rdquo; as &ldquo;no
                problem&rdquo; fails open, and the crudest automation is the one that
                produces the least data.{' '}
              </strong>
            )}
            {state.result.answered && state.result.flagged && (
              <strong>
                Answered correctly and still caught — that is the CAPTCHA working, and it is
                a result rather than a failure.{' '}
              </strong>
            )}
            Answered and flagged are separate outcomes on purpose; this challenge folds them
            into <code>solved</code>, which is why all three are shown. One run is not a
            rate — this result goes in no ledger.
          </p>
        </div>
      )}
    </div>
  );
}
