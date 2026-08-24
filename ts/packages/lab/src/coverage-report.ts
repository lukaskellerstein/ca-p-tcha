/**
 * The coverage matrix, rendered for a person (spec 04 §8.2).
 *
 * `reports/coverage.json` is machine-readable and the console table scrolls
 * away, so neither survives as the thing you look at when deciding what a
 * family's number means. This renders the one comparison the whole of spec 04
 * exists to produce, side by side:
 *
 *   legacy@0.5   what every published number in this repository was measured at
 *   cal@5% FPR   the same trials at a threshold measured against a reference
 *
 * The difference between those two columns is the answer to §1's question —
 * how much of Experiment 03's matrix was the challenge family, and how much was
 * the threshold we happened to pick.
 *
 * ## What it refuses to render
 *
 * A rate with no meaning behind it is worse than a blank, so:
 *
 *   - a **void** row (the negative control escapes at the calibrated cut) is
 *     marked, because its other numbers are decoration (spec 01 §8.5);
 *   - a **degenerate** column is labelled rather than omitted — a reader
 *     comparing families needs to see why one column is all 1.00 (§3.2);
 *   - a **third-party** row is grouped apart and never pooled with ours: their
 *     verdict is a decision, not a feature vector, and for the families here it
 *     rests on the answer alone, never on behaviour (§5, §7);
 *   - an **uncalibratable** family says so instead of showing a cut it does not
 *     have (§3.5).
 */

import { CHALLENGE_SIGNALS } from '@pie/core';
import { esc } from './html.js';

type Rate = { k: number; n: number; p: number; lo: number; hi: number };

type ArmCell = {
  answered: Rate;
  answer_is_degenerate?: boolean;
  flagged: Rate;
  flagged_legacy?: Rate | null;
  flagged_calibrated?: Rate | null;
  flag_is_degenerate?: boolean;
  /**
   * Median wall-clock a client spent per solve, ms (spec 04 §5.2).
   *
   * The column that replaces a flag rate on a proof-of-work family. Wall-clock
   * only — CPU-seconds are not reachable from the page, so the spec's request
   * for both is half-delivered and says so.
   */
  cost_ms?: number | null;
  has_owned_detector?: boolean;
  errors?: number;
};

export type CoverageRow = {
  family: string;
  difficulty: string;
  trials: number;
  detector_version?: string | null;
  pie?: ArmCell;
  'robotic-line'?: ArmCell;
};

export type CoverageFile = {
  generated_at: string;
  difficulty: string;
  trials: number;
  profile: { id: string; source: string };
  rows: CoverageRow[];
};

const ci = (r: Rate | null | undefined) =>
  r
    ? `${r.k}/${r.n} <span class="ci">[${Math.round(r.lo * 100)}–${Math.round(r.hi * 100)}]</span>`
    : '—';

/** A family is void when its negative control escapes the calibrated cut. */
function isVoid(row: CoverageRow): boolean {
  const c = row['robotic-line'];
  if (!c || c.flag_is_degenerate || c.has_owned_detector === false) return false;
  const cal = c.flagged_calibrated;
  return !!cal && cal.k < cal.n;
}

function cell(arm: ArmCell | undefined, key: 'flagged_legacy' | 'flagged_calibrated'): string {
  if (!arm) return '<td>—</td>';
  if (arm.flag_is_degenerate) {
    const c = arm.cost_ms;
    return `<td class="degen">degenerate<br /><small>no human signal${
      typeof c === 'number' ? ` · cost <strong>${Math.round(c)} ms</strong>/solve` : ''
    }</small></td>`;
  }
  if (arm.has_owned_detector === false) {
    return '<td class="degen">third party<br /><small>their verdict, on the answer alone</small></td>';
  }
  const r = arm[key];
  if (!r && key === 'flagged_calibrated') {
    return '<td class="degen">uncalibratable<br /><small>reference has no spread</small></td>';
  }
  return `<td>${ci(r)}</td>`;
}

const STYLE = `
  body{font:15px/1.6 ui-sans-serif,system-ui,sans-serif;max-width:64rem;margin:48px auto;padding:0 20px;color-scheme:light dark}
  h1{margin-bottom:4px} h2{margin-top:38px}
  .lede{opacity:.8;margin-top:4px}
  table{border-collapse:collapse;width:100%;margin:14px 0}
  th,td{border:1px solid #8883;padding:7px 10px;text-align:left;vertical-align:top}
  thead th{background:#8881;font-size:13px}
  tbody th{font-weight:600}
  .ci{opacity:.6;font-size:12px}
  small.beh{color:#2f7d55} small.tech{color:#a3760a}
  .degen{opacity:.7;font-size:13px}
  .warn{border-left:4px solid #a3760a;background:#a3760a14;padding:10px 14px;border-radius:6px}
  .warn.void{border-left-color:#c0392b;background:#c0392b14}
  tr.void{background:#c0392b0d}
  .tag.void{color:#c0392b;font-size:11px;border:1px solid #c0392b66;border-radius:999px;padding:1px 6px}
`;

/** A complete page, so it can be opened straight from `reports/`. */
export function renderCoveragePage(file: CoverageFile): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Coverage matrix — ca-p-tcha</title>
<style>${STYLE}</style></head>
<body>${renderCoverageReport(file)}</body>
</html>
`;
}

export function renderCoverageReport(file: CoverageFile): string {
  const ours = file.rows.filter((r) => r['robotic-line']?.has_owned_detector !== false);
  const third = file.rows.filter((r) => r['robotic-line']?.has_owned_detector === false);
  const voids = ours.filter(isVoid);

  const rowHtml = (r: CoverageRow) => {
    const sig = CHALLENGE_SIGNALS[r.family];
    const behavioural = sig?.signals.includes('behaviour') ?? false;
    return `<tr class="${isVoid(r) ? 'void' : ''}">
      <th>${esc(r.family)}${isVoid(r) ? ' <span class="tag void">VOID</span>' : ''}
        <br /><small class="${behavioural ? 'beh' : 'tech'}">${
          behavioural ? 'behavioural' : 'not behavioural'
        }${sig ? ` · ${sig.signals.join(' + ')}` : ''}</small></th>
      <td>${r.pie?.answer_is_degenerate ? '<span class="degen">degenerate</span>' : ci(r.pie?.answered)}</td>
      ${cell(r.pie, 'flagged_legacy')}
      ${cell(r.pie, 'flagged_calibrated')}
      ${cell(r['robotic-line'], 'flagged_legacy')}
      ${cell(r['robotic-line'], 'flagged_calibrated')}
    </tr>`;
  };

  const table = (rows: CoverageRow[]) => `<table>
    <thead>
      <tr><th rowspan="2">family</th><th rowspan="2">PIE answered</th>
        <th colspan="2">PIE flagged</th><th colspan="2">control flagged</th></tr>
      <tr><th>legacy@0.5</th><th>cal@5% FPR</th><th>legacy@0.5</th><th>cal@5% FPR</th></tr>
    </thead>
    <tbody>${rows.map(rowHtml).join('')}</tbody>
  </table>`;

  return `<h1>Coverage matrix</h1>
<p class="lede">
  ${file.rows.length} families &middot; N=${file.trials} per arm &middot; rung
  <code>${esc(file.difficulty)}</code> &middot; profile <code>${esc(file.profile.id)}</code>
  (<strong>${esc(file.profile.source)}</strong>) &middot; ${esc(file.generated_at)}
</p>

<p class="warn">
  <strong>These are not solve rates.</strong> The plan comes from each adapter's oracle, so
  perception is bypassed entirely and only the delivery varies. And the profile is a
  <strong>synthetic fixture</strong>, not a person — no number here is about a human.
</p>

${
  voids.length > 0
    ? `<p class="warn void">
    <strong>${voids.length} famil${voids.length === 1 ? 'y is' : 'ies are'} VOID</strong> at the
    calibrated cut: ${voids.map((v) => `<code>${esc(v.family)}</code>`).join(', ')}. Their negative
    control is not flagged, so a detector that cannot catch a straight constant-velocity line has
    not earned any of its other numbers (spec&nbsp;01 §8.5). Those rows are decoration, and
    widening the cut until they pass would delete the only thing that would have caught it.
  </p>`
    : ''
}

<h2>Ours — eleven replicas, each with a detector we wrote</h2>
${table(ours)}

<h2>Third party — CAPTCHAs we did not write</h2>
<p class="lede">
  Grouped apart deliberately. An owned detector's flag rate and a third party's are different
  kinds of number, and a table that pools them has destroyed the distinction the experiment was
  built to make. Every self-hostable one measured here judges the <em>answer</em> or the
  <em>CPU cost</em> — none watches behaviour.
</p>
<p class="lede">
  Where a family's flag is degenerate the cell carries a <strong>cost</strong> instead: the
  wall-clock a client spends per solve. Proof-of-work's defence was never behavioural, it is
  economic, so the honest question is how expensive it actually is. Measured against an agent
  spending <strong>4&ndash;9 minutes per trial</strong> on inference, a sub-second proof-of-work
  is three to four orders of magnitude away from mattering.
</p>
${table(third)}

<h2>How to read the two flag columns</h2>
<p class="lede">
  <code>legacy@0.5</code> is the hand-picked threshold every published number in this repository
  was measured at. <code>cal@5%&nbsp;FPR</code> is the same trials at a cut placed against a
  reference population, so it means &ldquo;at a 5% false-positive rate, this family catches the
  arm this often&rdquo; &mdash; comparable across families for the first time. Where the two
  disagree, the old number was a property of the threshold rather than of the challenge.
</p>`;
}
