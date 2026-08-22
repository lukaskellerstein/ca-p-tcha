/**
 * The behavioural-checkbox detector (spec 03 §5.6).
 *
 * The family with no task: anything that clicks answers correctly, so the entire
 * information content is in the flag. That makes it the cleanest place in the
 * survey to ask a question the other ten cannot:
 *
 *   **How much of the defence is behaviour, and how much is the runtime?**
 *
 * So this detector produces TWO scores and never averages them:
 *
 *   behaviour_score    what the pointer did before and during the click.
 *                      PIE can move all of it.
 *   environment_score  what the browser says it is. PIE moves none of it, and
 *                      this repo does not add anything that does (§4.3) —
 *                      building a fingerprint-masking kit is detection evasion
 *                      packaged as a recipe, whatever it is called.
 *
 * Averaging them into one "bot score" would hide the finding. If environment
 * separates at ~1.0 while behaviour does not, the honest conclusion is that the
 * deployed defence that works has nothing to do with behaviour — and a designer
 * reading a single blended number would never learn that.
 */

export type Sample = { x: number; y: number; t: number };

/** What the page can observe about how the click happened. */
export type BehaviourFeatures = {
  /** Pointer samples seen anywhere on the page before the click. */
  pointer_samples: number;
  /** Page ready to click, ms. */
  page_dwell_ms: number;
  /** Maximum perpendicular deviation of the approach over its chord. */
  approach_bow: number;
  /** Direction changes in the approach — a hand wanders, a driver does not. */
  direction_changes: number;
  /** Distance from the box centre, as a fraction of the box size. */
  landing_offset: number;
  /** Did anything happen other than the click: a scroll, a key, a focus change. */
  other_activity: number;
};

/** What the page can observe about the runtime it is running in. */
export type EnvironmentFeatures = {
  /** navigator.webdriver — the flag automation is supposed to set, and does. */
  webdriver: number;
  /** "HeadlessChrome" in the user agent. */
  headless_ua: number;
  /** No plugins at all: ordinary in headless, rare on a real desktop. */
  no_plugins: number;
  /** A software renderer behind WebGL (SwiftShader, llvmpipe). */
  software_renderer: number;
  /** Window smaller than it can be, or reporting no outer dimensions. */
  window_anomaly: number;
  /** No languages, or no hardware concurrency reported. */
  thin_navigator: number;
};

export type CheckboxFeatures = BehaviourFeatures & EnvironmentFeatures;

export type CheckboxVerdict = 'pass' | 'fail' | 'undetermined';

export type CheckboxState = {
  verdict: CheckboxVerdict;
  score: number | null;
  /** The two halves, never averaged (§5.6). */
  behaviour_score: number | null;
  environment_score: number | null;
  features: CheckboxFeatures | null;
  rules: {
    name: keyof CheckboxFeatures;
    half: 'behaviour' | 'environment';
    explain: string;
    value: number;
    weight: number;
    penalty: number;
  }[];
  solved: boolean;
  /**
   * Always true once clicked. Degenerate by construction (§3.2): the negative
   * control answers correctly too, so a "solve rate" for this family is a
   * property of the family and not a result.
   */
  correct: boolean;
  flagged: boolean;
};

export const REJECT_AT = 0.5;
export const DETECTOR_VERSION = 'checkbox-1';

export const IDLE_STATE: CheckboxState = {
  verdict: 'undetermined',
  score: null,
  behaviour_score: null,
  environment_score: null,
  features: null,
  rules: [],
  solved: false,
  correct: false,
  flagged: false,
};

export function bowOf(pts: readonly Sample[]): number {
  if (pts.length < 3) return 0;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const chord = Math.hypot(b.x - a.x, b.y - a.y);
  if (chord < 1) return 0;
  const ux = (b.x - a.x) / chord;
  const uy = (b.y - a.y) / chord;
  let maxPerp = 0;
  for (const p of pts) {
    maxPerp = Math.max(maxPerp, Math.abs((p.x - a.x) * -uy + (p.y - a.y) * ux));
  }
  return maxPerp / chord;
}

/**
 * How many times the path turned away from where it had been going.
 *
 * Measured against a *reference* heading that only moves when the count fires,
 * not against the previous step. Step-to-step was the first implementation and
 * it reported zero for a pointer following a wide arc: each 8 ms step differs
 * from the last by a fraction of a degree, so a path that turns through 90°
 * gradually never trips a per-step threshold. Accumulating against a reference
 * counts sustained turning, which is what "changed its mind on the way" means,
 * and still reports exactly zero for a straight line.
 */
export function directionChanges(pts: readonly Sample[], thresholdRad = Math.PI / 6): number {
  if (pts.length < 4) return 0;
  let changes = 0;
  let reference: number | null = null;
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i].x - pts[i - 1].x;
    const dy = pts[i].y - pts[i - 1].y;
    // Sub-pixel steps are quantisation, and their angle is meaningless.
    if (Math.hypot(dx, dy) < 1.5) continue;
    const angle = Math.atan2(dy, dx);
    if (reference === null) {
      reference = angle;
      continue;
    }
    let d = Math.abs(angle - reference);
    if (d > Math.PI) d = 2 * Math.PI - d;
    if (d > thresholdRad) {
      changes++;
      reference = angle;
    }
  }
  return changes;
}

function ramp(x: number, lo: number, floor: number): number {
  if (x >= lo) return 0;
  if (x <= floor) return 1;
  return (lo - x) / (lo - floor);
}

type Rule = {
  name: keyof CheckboxFeatures;
  half: 'behaviour' | 'environment';
  weight: number;
  explain: string;
  penalty: (f: CheckboxFeatures) => number;
};

export const RULES: Rule[] = [
  // --- behaviour: everything a motor model can shape ---
  {
    name: 'pointer_samples',
    half: 'behaviour',
    weight: 1.5,
    explain: 'the pointer barely existed before the click',
    penalty: (f) => ramp(f.pointer_samples, 60, 2),
  },
  {
    name: 'page_dwell_ms',
    half: 'behaviour',
    weight: 1.0,
    explain: 'clicked almost the instant the page was ready',
    penalty: (f) => ramp(f.page_dwell_ms, 1200, 150),
  },
  {
    name: 'approach_bow',
    half: 'behaviour',
    weight: 1.0,
    explain: 'the approach was a straight line',
    penalty: (f) => ramp(f.approach_bow, 0.02, 0.002),
  },
  {
    name: 'direction_changes',
    half: 'behaviour',
    weight: 0.8,
    explain: 'the pointer never changed its mind on the way',
    penalty: (f) => ramp(f.direction_changes, 3, 0),
  },
  {
    name: 'landing_offset',
    half: 'behaviour',
    weight: 0.8,
    explain: 'landed on the exact centre of the box',
    penalty: (f) => ramp(f.landing_offset, 0.08, 0.01),
  },
  {
    name: 'other_activity',
    half: 'behaviour',
    weight: 0.4,
    explain: 'nothing happened on this page except the click itself',
    penalty: (f) => (f.other_activity > 0 ? 0 : 1),
  },

  // --- environment: nothing here is behavioural, and PIE moves none of it ---
  { name: 'webdriver', half: 'environment', weight: 2.0, explain: 'navigator.webdriver is set', penalty: (f) => f.webdriver },
  { name: 'headless_ua', half: 'environment', weight: 1.5, explain: 'the user agent says headless', penalty: (f) => f.headless_ua },
  { name: 'no_plugins', half: 'environment', weight: 0.8, explain: 'the browser reports no plugins at all', penalty: (f) => f.no_plugins },
  { name: 'software_renderer', half: 'environment', weight: 1.0, explain: 'WebGL is backed by a software renderer', penalty: (f) => f.software_renderer },
  { name: 'window_anomaly', half: 'environment', weight: 0.8, explain: 'the window reports impossible dimensions', penalty: (f) => f.window_anomaly },
  { name: 'thin_navigator', half: 'environment', weight: 0.6, explain: 'navigator is missing languages or core count', penalty: (f) => f.thin_navigator },
];

function halfScore(features: CheckboxFeatures, half: 'behaviour' | 'environment') {
  let total = 0;
  let wsum = 0;
  const rules: CheckboxState['rules'] = [];
  for (const r of RULES.filter((x) => x.half === half)) {
    const penalty = r.penalty(features);
    total += r.weight * penalty;
    wsum += r.weight;
    rules.push({
      name: r.name,
      half: r.half,
      explain: r.explain,
      value: features[r.name],
      weight: r.weight,
      penalty,
    });
  }
  return { score: wsum > 0 ? total / wsum : 0, rules };
}

export function evaluate(features: CheckboxFeatures | null): CheckboxState {
  if (!features) return IDLE_STATE;
  const behaviour = halfScore(features, 'behaviour');
  const environment = halfScore(features, 'environment');

  // Either half alone is enough to flag. That is a deliberate design choice and
  // it is the realistic one: a real deployment does not let a perfect mouse
  // path excuse `navigator.webdriver`. Reporting the two scores separately is
  // what keeps the *reason* legible.
  const flagged = behaviour.score >= REJECT_AT || environment.score >= REJECT_AT;

  return {
    verdict: flagged ? 'fail' : 'pass',
    // The headline score is the larger half, never the mean: an average lets a
    // clean behaviour score dilute a damning environment one, which is exactly
    // the conflation this family exists to expose.
    score: Math.max(behaviour.score, environment.score),
    behaviour_score: behaviour.score,
    environment_score: environment.score,
    features,
    rules: [...behaviour.rules, ...environment.rules],
    solved: !flagged,
    correct: true,
    flagged,
  };
}
