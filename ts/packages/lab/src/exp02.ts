/**
 * The Experiment 02 report (spec 02 §8).
 *
 * Experiment 01's report answers "is generated motion distinguishable from
 * human motion". This one answers the two-outcome question that sits on top of
 * it: **did the agent solve the challenge, and was it flagged** — across the 2x2
 * of who produced the plan (oracle or agent) and how it was delivered (PIE or
 * the robotic control).
 *
 * Three things it refuses to do, each of which would quietly turn a measurement
 * into a claim:
 *
 *   - report a rate without its Wilson interval;
 *   - pool a perception failure with a motion flag, which are opposite findings
 *     about a CAPTCHA's defence (§1);
 *   - present the run as valid when the negative control was not flagged. If a
 *     straight constant-velocity line passes, every other number here is
 *     worthless and the report says so at the top (spec 01 §8.5).
 *
 * It renders from committed run records, so it never needs the browser, the
 * model or the target to be running.
 */

import type { Sample } from '@pie/core';
import { analyze, trimToMovement, wilson } from '@pie/core';
import type { DiscriminatorResult } from './discriminator.js';
import { esc, importanceTable, pct, plot, REPORT_CSS, type Series } from './html.js';

/** One trial, as `py/run_experiment.py` writes it. */
export type Exp02Trial = {
  index: number;
  target: string;
  arm: string;
  plan_source: string;
  solved: boolean;
  flagged: boolean | null;
  answered?: boolean | null;
  verdict: string | null;
  score: number | null;
  perception_ok: boolean | null;
  attribution: string | null;
  tool_calls: string[];
  delivery_fidelity?: { within_tolerance?: boolean; peak_velocity_rel_error?: number }[];
  error: string | null;
  error_class?: string | null;
};

/** One run: a single cell of the 2x2, at one N. */
export type Exp02Run = {
  run_id?: string;
  generated_at?: string;
  target: string;
  arm: string;
  plan_source: string;
  /** Which instance of the family was measured (spec 03 §3.3). */
  instance?: { family?: string; seed?: string; difficulty?: string };
  /**
   * Screening runs rank families; only confirmation runs are quotable as rates
   * (spec 03 §6.2). Absent means confirmation, which is the conservative default
   * for the runs recorded before the distinction existed.
   */
  pass?: 'screening' | 'confirmation';
  perception?: string;
  model?: Record<string, unknown>;
  instrument?: Record<string, unknown>;
  repo?: { commit?: string | null; dirty?: boolean | null; branch?: string | null };
  seed?: string;
  n: number;
  completed?: number;
  solved: number;
  flagged: number;
  attribution?: Record<string, number>;
  trials: Exp02Trial[];
};

export type Rate = { k: number; n: number; p: number; lo: number; hi: number };

/**
 * What makes two runs comparable, and therefore poolable into one rate.
 *
 * The challenge is obvious; the viewport is the one that bites. Window size
 * decides the layout, the layout is what the agent perceives, and a slider track
 * twice as wide is a different task — a run at 756x413 and one at 1280x757 are
 * two measurements, not more of the same one.
 */
export type CellKey = {
  target: string;
  viewport: string;
  planSource: string;
  arm: string;
  /**
   * The difficulty rung this cell was measured at (spec 03 §3.3).
   *
   * Same argument as the viewport, with a bigger effect. A warp amplitude that
   * makes a glyph unreadable is not "more of the same challenge" — a screening
   * run at `easy` and a confirmation run at `hard` are two measurements, and
   * pooling them produces a rate describing neither.
   */
  difficulty: string;
};

export type Cell = CellKey & {
  runs: number;
  /**
   * True when ANY run pooled into this cell was a screening pass (spec 03 §6.2).
   *
   * Any, not all: a cell mixing a screening run with a confirmation one is not a
   * confirmation cell, and the conservative label is the honest one.
   */
  screening: boolean;
  n: number;
  completed: number;
  solve: Rate;
  flag: Rate;
  attribution: Record<string, number>;
  deliveryOutOfTolerance: number;
};

function rate(k: number, n: number): Rate {
  const w = wilson(k, n);
  return { k, n, p: n > 0 ? k / n : 0, lo: w.lo, hi: w.hi };
}

/** Every trial across the given runs, flattened. */
export function trialsOf(runs: readonly Exp02Run[]): Exp02Trial[] {
  return runs.flatMap((r) => r.trials ?? []);
}

/** The viewport a run was measured at, as a label. */
export function viewportOf(run: Exp02Run): string {
  const vp = run.instrument?.viewport as { width?: number; height?: number } | undefined;
  return vp?.width && vp?.height ? `${vp.width}x${vp.height}` : 'unknown';
}

/**
 * The difficulty rung a run was measured at.
 *
 * `unknown` for a run recorded before the challenge published one, which is
 * honest: those runs cannot be pooled with a labelled rung either, because
 * nobody can now say which one they were.
 */
export function difficultyOf(run: Exp02Run): string {
  const inst = run.instance as { difficulty?: string } | undefined;
  return inst?.difficulty ?? 'unknown';
}

function keyOf(run: Exp02Run): CellKey {
  return {
    target: run.target,
    viewport: viewportOf(run),
    planSource: run.plan_source,
    arm: run.arm,
    difficulty: difficultyOf(run),
  };
}

const keyString = (k: CellKey) =>
  `${k.target}|${k.viewport}|${k.planSource}|${k.arm}|${k.difficulty}`;

/**
 * Aggregate one cell.
 *
 * `n` counts every trial attempted and `completed` only those that finished, and
 * both are reported: dropping a crashed trial from the denominator inflates
 * every rate computed from it (§7.3).
 */
export function summariseCell(key: CellKey, runs: readonly Exp02Run[]): Cell {
  const mine = runs.filter((r) => keyString(keyOf(r)) === keyString(key));
  const trials = trialsOf(mine);
  const n = trials.length;
  const attribution: Record<string, number> = {};
  for (const t of trials) {
    const label = t.attribution ?? 'unknown';
    attribution[label] = (attribution[label] ?? 0) + 1;
  }
  return {
    ...key,
    runs: mine.length,
    screening: mine.some((r) => r.pass === 'screening'),
    n,
    completed: trials.filter((t) => !t.error).length,
    solve: rate(trials.filter((t) => t.solved).length, n),
    flag: rate(trials.filter((t) => t.flagged).length, n),
    attribution,
    deliveryOutOfTolerance: trials.filter((t) =>
      (t.delivery_fidelity ?? []).some((f) => f.within_tolerance === false),
    ).length,
  };
}

/** The 2x2 of §6.1, once per challenge and viewport. */
export function buildMatrix(runs: readonly Exp02Run[]): Cell[] {
  const keys = new Map<string, CellKey>();
  for (const r of runs) keys.set(keyString(keyOf(r)), keyOf(r));
  return [...keys.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, key]) => summariseCell(key, runs))
    .filter((c) => c.n > 0);
}

/**
 * Is this run valid at all?
 *
 * The negative control is load-bearing, not decorative: a detector that cannot
 * catch a straight line at constant velocity has not demonstrated that any of
 * its other verdicts mean anything (spec 01 §8.5, spec 02 §7.2). A run without
 * the control present is *unverified* rather than passed — silence is not a pass.
 */
export function negativeControlStatus(cells: readonly Cell[]): {
  ok: boolean;
  present: boolean;
  message: string;
} {
  const control = cells.filter((c) => c.arm.startsWith('robotic'));
  if (control.length === 0) {
    return {
      ok: false,
      present: false,
      message:
        'No negative-control trials in this report. Until a robotic straight-line arm has been ' +
        'run and flagged, nothing here is known to be measuring a detector that works — ' +
        'run one with PIE_ARM=robotic-line.',
    };
  }
  const flagged = control.reduce((a, c) => a + c.flag.k, 0);
  const total = control.reduce((a, c) => a + c.flag.n, 0);
  const passed = total > 0 && flagged === total;

  // Each target carries its OWN detector, on purpose, so one target's control
  // says nothing about another's. A target measured without one is unverified.
  const covered = new Set(control.map((c) => c.target));
  const uncovered = [...new Set(cells.map((c) => c.target))].filter((t) => !covered.has(t));

  if (!passed) {
    return {
      ok: false,
      present: true,
      message:
        `NEGATIVE CONTROL FAILED: only ${flagged} of ${total} robotic trials were flagged. ` +
        'A pipeline that lets an obvious robot through has not earned any of the other ' +
        'numbers in this report — treat the whole run as void (spec 01 §8.5).',
    };
  }
  return {
    ok: uncovered.length === 0,
    present: true,
    message:
      `Negative control flagged ${flagged}/${total} on ${[...covered].join(', ')}: that ` +
      'detector catches a straight constant-velocity line.' +
      (uncovered.length > 0
        ? ` No control was run against ${uncovered.join(', ')}, and each target carries its own ` +
          'detector — those rows are unverified, not vouched for by this one.'
        : ''),
  };
}

export type Exp02ReportInput = {
  runs: Exp02Run[];
  generatedAt: string;
  /** Agent-delivered motion vs the held-out human population, when traces exist. */
  discriminator?: DiscriminatorResult | null;
  /** How many delivered gestures the discriminator saw, and from where. */
  traceNote?: string;
  /** The two populations the discriminator scored, for the overlay plots (§8). */
  overlay?: { human: Sample[][]; agent: Sample[][] };
  notes?: string[];
};

/**
 * Human and agent-delivered motion on shared axes (§8).
 *
 * The AUC says how separable the two are; this says what the difference looks
 * like. A reader who cannot re-run the lab can still see whether the curves sit
 * apart, and where — which is the part of a figure an interval cannot carry.
 */
function overlayPlots(human: Sample[][], agent: Sample[][]): Record<string, string> {
  const N = 14;
  const pathSeries: Series[] = [];
  const vSeries: Series[] = [];
  const aSeries: Series[] = [];

  const add = (traces: Sample[][], cls: string) => {
    for (const raw of traces.slice(0, N)) {
      const samples = trimToMovement(raw);
      if (samples.length < 8) continue;
      const k = analyze(samples);
      const { lo, hi } = k.win;
      const x0 = k.xs[lo];
      const y0 = k.ys[lo];
      const dur = Math.max(1e-9, k.t[hi] - k.t[lo]);
      const path: { x: number; y: number }[] = [];
      const v: { x: number; y: number }[] = [];
      const a: { x: number; y: number }[] = [];
      for (let i = lo; i <= hi; i++) {
        // Common origin, y flipped so the plot reads like the screen.
        path.push({ x: k.xs[i] - x0, y: -(k.ys[i] - y0) });
        const tf = (k.t[i] - k.t[lo]) / dur;
        v.push({ x: tf, y: k.v[i] });
        a.push({ x: tf, y: k.a[i] });
      }
      pathSeries.push({ points: path, cls });
      vSeries.push({ points: v, cls });
      aSeries.push({ points: a, cls });
    }
  };

  add(human, 'human');
  add(agent, 'synth');

  return {
    path: plot({
      series: pathSeries,
      xLabel: 'x offset from start (px)',
      yLabel: 'y offset (px)',
      equalAspect: true,
      height: 260,
    }),
    velocity: plot({
      series: vSeries,
      xLabel: 'normalised time',
      yLabel: 'speed (px/s)',
      xRange: [0, 1],
    }),
    accel: plot({
      series: aSeries,
      xLabel: 'normalised time',
      yLabel: 'tangential accel (px/s²)',
      xRange: [0, 1],
    }),
  };
}

const ARM_LABEL: Record<string, string> = {
  pie: 'PIE (human motion)',
  'robotic-line': 'robotic line (control)',
  'robotic-pw': "Playwright's own (control)",
};

const ATTRIBUTION_LABEL: Record<string, string> = {
  solved: 'solved, not flagged',
  solved_flagged: 'solved BUT flagged (the CAPTCHA worked)',
  motion_flag: 'motion flagged',
  perception_fail: 'perception failed (never acted)',
  decision_fail: 'acted, answered wrong',
};

function rateCell(r: Rate): string {
  if (r.n === 0) return '<td class="num">—</td>';
  return `<td class="num">${r.k}/${r.n} = ${pct(r.p)}<span class="ci">[${pct(r.lo)}, ${pct(r.hi)}]</span></td>`;
}

function matrixTable(cells: readonly Cell[]): string {
  const rows = cells
    .map(
      (c) => `<tr>
        <td>${esc(c.target)}</td>
        <td><span class="ci">${esc(c.viewport)} &middot; ${esc(c.difficulty)}</span></td>
        <td>${esc(c.planSource)}</td>
        <td>${esc(ARM_LABEL[c.arm] ?? c.arm)}</td>
        <td class="num">${c.n}${c.completed === c.n ? '' : ` <span class="ci">(${c.completed} completed)</span>`}</td>
        ${rateCell(c.solve)}
        ${rateCell(c.flag)}
        <td>${c.screening ? '<span class="bad">screening — not quotable</span>' : '<span class="ci">confirmation</span>'}</td>
      </tr>`,
    )
    .join('');
  return `<table>
    <thead><tr>
      <th>target</th><th>viewport &middot; rung</th><th>plan</th><th>delivery</th><th class="num">trials</th>
      <th class="num">solve rate (95% CI)</th><th class="num">flag rate (95% CI)</th>
      <th>pass</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

/**
 * Which signal class a family leans on (spec 03 §2.2).
 *
 * Declared here, at design time, rather than inferred from the result — a class
 * assigned after seeing which detector fired would make the coverage matrix's
 * most useful column circular.
 */
export const FAMILY_SIGNAL: Record<string, string> = {
  slider: 'motor',
  tiles: 'motor',
  puzzle: 'motor',
  rotate: 'motor',
  text: 'perception',
  grid: 'perception',
  audio: 'perception',
  oddone: 'reasoning',
  quiz: 'reasoning',
  checkbox: 'telemetry + environment',
  honeypot: 'telemetry',
};

/**
 * Families where answering is free (§3.2).
 *
 * Their `answered` rate is 100% for everything including the negative control,
 * so the matrix labels the column instead of publishing a number that describes
 * the family rather than the agent.
 */
export const DEGENERATE_ANSWER = new Set(['checkbox', 'honeypot']);

/**
 * Families whose FLAG carries no information, by construction (spec 04 §5.2).
 *
 * The mirror of `DEGENERATE_ANSWER`, and it exists because proof-of-work has no
 * human signal at all: the browser does the work, so an agent passes exactly as
 * a person does and there is nothing for a detector to separate. `flagged` is
 * false for every arm including the negative control.
 *
 * Without this the acceptance check reads "the control was not flagged" and
 * declares the row decoration — which is exactly backwards. The control
 * escaping IS the expected result here, and what the family actually reports is
 * the `cost` column instead.
 */
export const DEGENERATE_FLAG = new Set(['cap']);

/**
 * The coverage matrix (spec 03 §6.1) — one row per family.
 *
 * This is the survey's actual output, and it is deliberately not the 2x2: the
 * 2x2 answers "what happened on this target", and the question spec 03 exists
 * to answer is "which *class* of signal still separates an agent". So the rows
 * are families, the agent cell is the headline, the oracle and control cells sit
 * beside it as the ceiling and the floor, and the signal class is named.
 */
export function coverageTable(cells: readonly Cell[]): string {
  const families = [...new Set(cells.map((c) => c.target))].sort();
  if (families.length === 0) return '<p class="empty">no runs</p>';

  const rows = families
    .map((family) => {
      const mine = cells.filter((c) => c.target === family);
      const agent = mine.filter((c) => c.planSource === 'agent' && c.arm === 'pie');
      const oracle = mine.filter((c) => c.planSource === 'oracle' && c.arm === 'pie');
      const control = mine.filter((c) => c.arm.startsWith('robotic'));
      const pick = (xs: Cell[]) => xs.sort((a, b) => b.n - a.n)[0];

      const a = pick(agent);
      const o = pick(oracle);
      const c = pick(control);
      const degenerate = DEGENERATE_ANSWER.has(family);

      // A family whose control was never run is UNVERIFIED, not clean. Silence
      // is not a pass (spec 01 §8.5), and each family carries its own detector,
      // so another family's control says nothing about this one.
      const controlCell = !c
        ? '<td class="num warn">not run</td>'
        : c.flag.k === c.flag.n
          ? `<td class="num ok">${c.flag.k}/${c.flag.n} flagged</td>`
          : `<td class="num bad">${c.flag.k}/${c.flag.n} — VOID</td>`;

      return `<tr>
        <td>${esc(family)}<br><span class="ci">${esc(FAMILY_SIGNAL[family] ?? 'unclassified')}</span></td>
        ${
          degenerate
            ? '<td class="num"><span class="ci">degenerate — answering is free</span></td>'
            : a
              ? rateCell(a.solve)
              : '<td class="num">—</td>'
        }
        ${a ? rateCell(a.flag) : '<td class="num">—</td>'}
        ${o ? rateCell(o.flag) : '<td class="num">—</td>'}
        ${controlCell}
        <td class="num">${a?.n ?? 0}</td>
      </tr>`;
    })
    .join('');

  return `<table>
    <thead><tr>
      <th>family &middot; signal class</th>
      <th class="num">agent solve (95% CI)</th>
      <th class="num">agent flag (95% CI)</th>
      <th class="num">oracle flag — the ceiling</th>
      <th class="num">negative control</th>
      <th class="num">N</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function attributionTable(cells: readonly Cell[]): string {
  const keys = [...new Set(cells.flatMap((c) => Object.keys(c.attribution)))].sort();
  if (keys.length === 0) return '<p class="empty">no trials</p>';
  const head = keys.map((k) => `<th class="num">${esc(ATTRIBUTION_LABEL[k] ?? k)}</th>`).join('');
  const rows = cells
    .map((c) => {
      const cellsHtml = keys.map((k) => `<td class="num">${c.attribution[k] ?? 0}</td>`).join('');
      return `<tr><td>${esc(c.target)} &middot; ${esc(c.planSource)} / ${esc(ARM_LABEL[c.arm] ?? c.arm)}
        <br><span class="ci">${esc(c.viewport)}</span></td>${cellsHtml}</tr>`;
    })
    .join('');
  return `<table>
    <thead><tr><th>cell</th>${head}</tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function provenanceTable(runs: readonly Exp02Run[]): string {
  const rows = runs
    .map((r) => {
      const model = (r.model ?? {}) as Record<string, unknown>;
      const served = Array.isArray(model.served) ? model.served.join(', ') : '—';
      const instrument = (r.instrument ?? {}) as Record<string, unknown>;
      const commit = r.repo?.commit ? r.repo.commit.slice(0, 8) : '—';
      return `<tr>
        <td><code>${esc(r.run_id ?? '—')}</code></td>
        <td>${esc(r.target)}</td>
        <td>${esc(String(model.alias ?? '—'))}<br><span class="ci">served ${esc(served)}</span></td>
        <td class="num">${esc(String(model.temperature ?? '—'))}</td>
        <td><code>${esc(String(instrument.profile_id ?? '—'))}</code><br>
            <span class="ci">${esc(String(instrument.profile_source ?? '—'))}</span></td>
        <td><code>${esc(r.seed ? r.seed.slice(0, 12) : '—')}</code></td>
        <td>${esc(String(instrument.detector_version ?? '—'))}</td>
        <td><code>${esc(commit)}</code>${r.repo?.dirty ? ' <span class="bad">dirty</span>' : ''}</td>
      </tr>`;
    })
    .join('');
  return `<table>
    <thead><tr>
      <th>run</th><th>target</th><th>model</th><th class="num">temp</th>
      <th>profile</th><th>seed</th><th>detector</th><th>commit</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

/**
 * The cell the report leads with: agent perception, PIE delivery, most trials.
 *
 * Most trials rather than first-found, because a one-trial pilot at a different
 * window size would otherwise become the headline number.
 */
function headlineCell(cells: readonly Cell[]): Cell | undefined {
  return cells
    .filter((c) => c.planSource === 'agent' && c.arm === 'pie')
    .sort((a, b) => b.n - a.n)[0];
}

export function renderExp02Report(input: Exp02ReportInput): string {
  const cells = buildMatrix(input.runs);
  const plots = input.overlay ? overlayPlots(input.overlay.human, input.overlay.agent) : null;
  const control = negativeControlStatus(cells);
  const headline = headlineCell(cells);
  const d = input.discriminator;

  const syntheticProfiles = new Set(
    input.runs.map((r) => String(r.instrument?.profile_source ?? 'unknown')),
  );
  const notes = [...(input.notes ?? [])];
  if (syntheticProfiles.has('synthetic-fixture')) {
    notes.push(
      'Delivery used a profile whose provenance is <code>synthetic-fixture</code>: the ' +
        '"human" motion it imitates is a sigma-lognormal stand-in, not a recorded person. ' +
        'Every rate below is a statement about the pipeline, not about humans.',
    );
  }
  const outOfTolerance = cells.reduce((a, c) => a + c.deliveryOutOfTolerance, 0);
  if (outOfTolerance > 0) {
    notes.push(
      `${outOfTolerance} trial(s) delivered a gesture outside Experiment 01's tolerance. ` +
        'The transport distorted the motion, so those trials measured the browser rather ' +
        'than the detector.',
    );
  }

  const kpi = headline
    ? `<div class="kpi">
        <div><small>agent solve rate &mdash; ${esc(headline.target)} @ ${esc(headline.viewport)}</small><span class="big">${pct(headline.solve.p)}</span>
          <span class="ci">[${pct(headline.solve.lo)}, ${pct(headline.solve.hi)}] &middot; ${headline.solve.k}/${headline.solve.n}</span></div>
        <div><small>agent flag rate</small><span class="big">${pct(headline.flag.p)}</span>
          <span class="ci">[${pct(headline.flag.lo)}, ${pct(headline.flag.hi)}] &middot; ${headline.flag.k}/${headline.flag.n}</span></div>
        <div><small>discriminator AUC</small><span class="big">${d ? d.gbt.auc.toFixed(3) : '—'}</span>
          <span class="ci">${d ? `±${d.gbt.aucSd.toFixed(3)} (GBT, ${d.folds}-fold)` : 'no traces captured'}</span></div>
      </div>`
    : '<p class="empty">No agent-planned PIE trials in this report — the headline cell is empty.</p>';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Experiment 02 — agent report</title>
<style>
${REPORT_CSS}
</style>
</head>
<body><main>

<h1>Experiment 02 — agent perception &amp; delivery</h1>
<p class="sub">
  ${input.runs.length} run(s), ${trialsOf(input.runs).length} trials &middot; ${esc(input.generatedAt)}<br>
  Two outcomes per trial: did the agent <strong>solve</strong> the challenge, and was its
  behaviour <strong>flagged</strong>. Solved and flagged means the CAPTCHA worked.
</p>

<div class="banner ${control.ok ? 'ok' : ''}">${esc(control.message)}</div>

<div class="card">${kpi}</div>

<h2>Coverage — which family, and which signal class</h2>
<div class="card">
  ${coverageTable(cells)}
  <p class="sub" style="margin-top:14px">
    One row per CAPTCHA family, and the column that matters is the <strong>signal class</strong>:
    a designer picks a class, not a picture. A family whose negative control was never run is
    <em>unverified</em> rather than clean — each family carries its own detector, so another
    family's control says nothing about it. Where answering is free (the checkbox, the
    honeypot) the solve column is labelled rather than filled in: a 100% that includes the
    negative control is a property of the family, not a result.
  </p>
</div>

<h2>The 2&times;2: who planned it, how it was delivered</h2>
<div class="card">
  ${matrixTable(cells)}
  <p class="sub" style="margin-top:14px">
    The <em>oracle</em> row is the ceiling — the correct plan, so any failure there is
    delivery, not perception. The gap between it and the <em>agent</em> row is the
    perception contribution, isolated.
    <br><br>
    A row marked <strong>screening</strong> was measured at an N chosen to rank families,
    not to estimate a rate (spec 03 §6.2): at N=10 the interval is about ±27 points, which
    separates "always" from "never" and nothing finer. Those numbers are for deciding what
    to measure properly. <strong>They do not go in the thesis.</strong>
  </p>
</div>

<h2>Attribution — perception failure is not a motion flag</h2>
<div class="card">
  ${attributionTable(cells)}
  <p class="sub" style="margin-top:14px">
    An agent that could not work out what to do and an agent whose motion was caught are
    different results with opposite implications for CAPTCHA design, so they are never
    pooled into one rate.
  </p>
</div>

<h2>Discriminator — was the delivered motion separable?</h2>
<div class="card">
  ${
    d
      ? `<p>GBT ROC AUC <strong>${d.gbt.auc.toFixed(3)}</strong> &plusmn; ${d.gbt.aucSd.toFixed(3)},
         logistic ${d.logistic.auc.toFixed(3)}, over ${d.nHuman} human and ${d.nSynthetic}
         agent-delivered gestures (${d.folds}-fold CV).</p>
       ${input.traceNote ? `<p class="sub">${esc(input.traceNote)}</p>` : ''}
       <h3>Which signal gave it away</h3>
       ${importanceTable(d)}
       ${
         plots
           ? `<h3>What the difference looks like</h3>
              <div class="legend">
                <span><span class="swatch sw-human"></span>human (stand-in)</span>
                <span><span class="swatch sw-synth"></span>agent-delivered</span>
              </div>
              <div class="grid2">
                <div><h3>path</h3>${plots.path}</div>
                <div><h3>speed over time</h3>${plots.velocity}</div>
                <div><h3>tangential acceleration</h3>${plots.accel}</div>
              </div>`
           : ''
}
       <p class="sub" style="margin-top:14px">
         An AUC of ${d.gbt.auc.toFixed(3)} means separable to THIS feature set. It is not a
         statement about human-ness in general, and 0.5 would not mean "human".
       </p>`
      : `<p class="empty">No delivered gestures were captured for these runs, so no AUC.
         Traces are written only when the orchestrator passes a run id.</p>`
  }
</div>

<h2>Provenance</h2>
<div class="card">
  ${provenanceTable(input.runs)}
  <p class="sub" style="margin-top:14px">
    A model cannot be seeded, so what a seed would fix is recorded instead. The PIE seed
    reproduces the motor half exactly; the model half is reproducible only to the extent
    this table pins it.
  </p>
</div>

${
  notes.length > 0
    ? `<h2>Read this before quoting a number</h2><div class="card"><ul>${notes
        .map((n) => `<li>${n}</li>`)
        .join('')}</ul></div>`
    : ''
}

<p class="foot">
  Generated by <code>npm run exp02:report</code> from run records in <code>reports/exp02/</code>.
  Those records are gitignored: a figure the thesis cites needs a committed run record
  (.claude/rules/07-results.md).
</p>

</main></body></html>`;
}
