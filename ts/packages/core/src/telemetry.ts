/**
 * The detector interface every challenge family implements (spec 04 §4.2).
 *
 * Eleven detectors were written page-first, each shaped to the one component
 * that called it, and the result was four incompatible contracts: nine families
 * exported `extractFeatures` over mutually incompatible argument lists, two
 * exported none at all, and `evaluate` took `(features, correct)`,
 * `(features, complete)`, `(features)` or raw samples depending on the family.
 *
 * That is invisible while each detector has exactly one caller inside its own
 * app. It becomes the blocking problem the moment a *second* caller — the
 * server-side verdict of spec 04 §4 — has to reach all eleven uniformly, and an
 * implementer who does not notice it writes eleven bespoke handler branches and
 * calls that the design.
 *
 * ## Why this lives in @pie/core and not, as spec 04 §4.2 says, in @pie/lab
 *
 * A detector is app code, and `eslint.config.js` makes an app importing
 * `@pie/lab` an error — a challenge page must not depend on the harness
 * measuring it. So the type that every detector's signature mentions cannot
 * live on the harness side. It belongs here, in the one package both a bundled
 * app and a Node scorer may import. **This is a deviation from spec 04 §4.2,
 * recorded rather than papered over** (`.claude/rules/07-results.md`).
 */

/**
 * Which instance of a family produced this telemetry.
 *
 * Structurally the same three fields `@pie/ui` and `@pie/lab` each declare for
 * their own side of the bridge. It is restated rather than imported because
 * this package sits underneath both, and a `@pie/core` that imported either
 * would invert the dependency direction the lint rules exist to hold.
 */
export type TelemetryInstance = {
  family: string;
  seed: string;
  difficulty: string;
};

/**
 * One challenge attempt, as the page observed it.
 *
 * `payload` is deliberately `unknown`: every family collects something
 * different — keystrokes, cell visits, an angular track — and a union of eleven
 * shapes here would make `@pie/core` know what the challenges are, which is
 * exactly the coupling the adapter seam exists to prevent. The family's own
 * `score` narrows it through its own guard, and is the only code that may.
 */
export type Telemetry = {
  /** The family this telemetry came from — `grid`, `slider`, … */
  family: string;
  instance: TelemetryInstance;
  /**
   * The challenge's own version, distinct from the detector's.
   *
   * Experiment 03 recorded the detector version and not this one, and the
   * challenge is equally part of what was measured — a scene generator that
   * changed between two runs makes them two measurements under one name.
   */
  challengeVersion: string;
  /** Family-specific. Narrowed by that family's guard, never read structurally. */
  payload: unknown;
};

/**
 * What a detector returns, and deliberately what it does not.
 *
 * There is **no verdict here, and no threshold**. `score` is a number; the
 * caller compares it to the operating point loaded from
 * `data/operating-points/` (spec 04 §3.4). That is what lets one cut serve the
 * page, the server and `scripts/calibrate-detectors.ts` without three copies of
 * a constant drifting apart — the failure spec 04 §1 exists to remove.
 */
export type DetectorScore = {
  /** Every feature the family measured, for the report and the discriminator. */
  features: Record<string, number>;
  /**
   * Composite in [0, 1]. Higher is more automated-looking.
   *
   * `null` when the attempt carried too little to score at all — an empty
   * gesture, no keystrokes. A caller must treat that as "no opinion" rather
   * than as a zero, because a zero is an active claim that the behaviour looked
   * human.
   */
  score: number | null;
  /**
   * Conditions that flag regardless of the composite.
   *
   * Generalises the `decisiveFacts` pattern that four detectors (audio, oddone,
   * quiz, text) already carry — an answer that existed before the audio
   * finished playing is not a matter of degree. Empty for the other seven, and
   * never optional, so a caller cannot forget that some families flag on a fact
   * rather than on a score.
   *
   * Calibration has to read this too: a decisive fact that ever fires on the
   * reference population puts a floor under the false-positive rate that no
   * threshold can lower (spec 04 §3.3 step 2).
   */
  decisive: string[];
  /**
   * Was the CHALLENGE answered correctly, however it was produced.
   *
   * Inside `score` rather than passed in by the caller, because the four
   * different second arguments the old `evaluate` signatures took (`correct`,
   * `complete`, `reached`, absent) *were* the heterogeneity being removed. Each
   * family already knows what answering means; it stops being the caller's job
   * to remember which word this one used.
   */
  answered: boolean;
};

/** The shape every family's detector module exports. Asserted by the contract test. */
export type DetectorModule = {
  DETECTOR_VERSION: string;
  score(t: Telemetry): DetectorScore;
};
