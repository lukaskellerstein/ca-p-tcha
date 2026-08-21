/**
 * Canonical types — the contracts between phases (PIE §3).
 *
 * UNITS ARE FIXED AND NON-NEGOTIABLE:
 *   position                 CSS px (float, sub-pixel)
 *   time                     ms
 *   velocity                 px/s
 *   tangential acceleration  px/s^2
 *   jerk                     px/s^3
 *   curvature                1/px
 *
 * Timestamps are ms; all derivatives are reported per second. The ms -> s
 * conversion happens exactly once, at the analyser boundary
 * (`src/kinematics/features.ts`), and nowhere else.
 */

/** A single observed pointer sample. x,y in CSS px (float). t in ms, page-relative, monotonic. */
export type Sample = { x: number; y: number; t: number };

export type Point = { x: number; y: number };

export type GestureKind = 'drag' | 'move' | 'click';

export type DeviceHint = 'mouse' | 'trackpad' | 'touch' | 'unknown';

/** What the page recorder produces. */
export type RawTrace = {
  samples: Sample[];
  meta: {
    device_hint: DeviceHint;
    viewport: { w: number; h: number };
    dpr: number;
    coalesced_events_used: boolean;
    pointer_type: string; // event.pointerType
    gesture: GestureKind;
  };
};

/** What the generator produces and the driver executes. */
export type Manifest = {
  samples: Sample[]; // t strictly increasing, t[0] === 0
  seed: string; // hex, reproduces this exact manifest
  profile_id: string;
  gesture: GestureKind;
};

// ---------------------------------------------------------------------------
// KinematicProfile (§5.3)
// ---------------------------------------------------------------------------

/** A fitted normal distribution. Every profile field is one of these unless noted. */
export type Dist = { mu: number; sigma: number };

export type DistP = Dist & { p05?: number; p50?: number; p95?: number };

export type DistMinMax = Dist & { min: number; max: number };

/** Chord-aligned control point offset, both components as fractions of |AB|. */
export type ControlPoint = { along: Dist; perp: Dist };

export type QuantizationMode = 'integer_delta' | 'subpixel';

export type KinematicProfile = {
  schema_version: '2.0';
  metadata: {
    profile_id: string;
    captured_at: string; // ISO8601
    trace_count: number;
    gesture: GestureKind;
    /**
     * Provenance. `capture` = fitted from real recorded human motion.
     * `synthetic-fixture` = fitted from the sigma-lognormal stand-in used to
     * exercise the pipeline when no human traces are available. The distinction
     * is load-bearing: a report built on a synthetic-fixture profile measures
     * the pipeline, not a human.
     */
    source: 'capture' | 'synthetic-fixture';
    capture: {
      device_hint: DeviceHint;
      viewport: { w: number; h: number };
      dpr: number;
      coalesced_events_used: boolean;
      median_sample_interval_ms: number;
      /**
       * Median chord length of the captured gestures, px. The profile's shape
       * fields are scale-free, but `duration_ms` and `peak_velocity_px_s` are
       * absolute, so the calibrator needs to know at what distance they were
       * measured. It is also the honest scale at which to read a lab report.
       */
      median_chord_px: number;
    };
    units: {
      length: 'css_px';
      time: 'ms';
      velocity: 'px/s';
      acceleration: 'px/s^2';
      jerk: 'px/s^3';
      curvature: '1/px';
    };
  };

  geometry: {
    _frame: string;
    control_point_1: ControlPoint;
    control_point_2: ControlPoint;
    /**
     * Pearson correlation between the two control points' perpendicular
     * offsets, across the fitted traces.
     *
     * Not in the spec's §5.3 sketch, but the marginals alone are not enough:
     * drawn independently, roughly a fifth of generated paths get opposite-sign
     * perps and bow into an S, which no hand does and which costs about a
     * percent of path efficiency — several sigma on a statistic whose sigma is
     * 0.009. A single measured number restores the pairing.
     */
    control_point_perp_correlation: number;
    drift: { amplitude_frac_chord: Dist; n_harmonics: number };
    path_efficiency: Dist;
    curvature_abs: Dist & { p95: number };
    overshoot_frac_chord: Dist;
  };

  timing: {
    duration_ms: Dist;
    peak_velocity_px_s: Dist;
    time_to_peak_frac: Dist;
    submovement_count: Dist;
    primary_amplitude_frac: Dist;
    corrective_onset_frac: Dist;
    sample_interval_ms: DistMinMax;
  };

  kinematics: {
    _note: string;
    velocity_px_s: Dist & { p05: number; p50: number; p95: number };
    tangential_accel_px_s2: Dist & { p05: number; p95: number };
    /** DIAGNOSTIC ONLY — never a fit target, see §6.5. */
    jerk_px_s3: Dist & { _role: string };
  };

  noise: {
    tremor_px: { sigma: number };
    tremor_hz: Dist;
    quantization: QuantizationMode;
  };

  pauses: {
    velocity_threshold_px_s: number;
    count: Dist;
    duration_ms: Dist;
  };
};

/** The five free parameters of the generator, fitted offline by Stage E (§6.6). */
export type Theta = {
  /** Primary submovement duration as a fraction of the gesture's total duration. */
  kappa_T: number;
  /** Global speed scale: total duration is divided by this. */
  kappa_v: number;
  /** Drift amplitude multiplier. */
  kappa_drift: number;
  /** Tremor sigma multiplier. */
  kappa_tremor: number;
  /** Corrective submovement amplitude share multiplier. */
  kappa_corr: number;
};

export type CalibratedProfile = KinematicProfile & {
  theta: Theta;
  loss: number;
  calibrated_at: string;
  generator_version: string;
  /** Per-target residuals from the calibration run, in units of the target's own sigma. */
  calibration_residuals: Record<string, number>;
};
