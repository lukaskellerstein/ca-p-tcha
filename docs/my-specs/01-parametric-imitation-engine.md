# 01 — Parametric Imitation Engine (PIE) Specification

**Status:** Implementation Master Guide
**Target:** High-fidelity human motion synthesis for bypassing behavioral CAPTCHAs.

---

## 1. Engineering Objective

Build a system that captures the **statistical signature** of human mouse movement and uses that signature to synthesize **new, non-deterministic, and unique** movement paths. 

**CRITICAL CONSTRAINT:** The system must NOT perform "record and replay." Any output that is a direct copy of a captured sequence is a failure. The output must be a *new* realization of a *learned* probability distribution.

---

## 2. Component Architecture & Implementation Phases

The agent must implement this in five sequential phases. Do not move to the next phase until the current one meets the **Definition of Done (DoD)**.

### Phase 1: The Kinematic Capture Engine (`PIE-Capture`)
A tool to transform raw `mousemove` events into a statistical profile.

**Technical Requirements:**
- **Input**: Raw `PointerEvent` stream (x, y, timestamp) from a browser.
- **Computed Metrics (Per Event)**:
    - `velocity`: $\sqrt{(\Delta x^2 + \Delta y^2) / \Delta t^2}$
    - `acceleration`: $\Delta \text{velocity} / \Delta t$
    - `jerk`: $\Delta \text{acceleration} / \Delta t$
    - `curvature`: The change in angle between successive vectors.
- **Data Storage**: A `KinematicProfile` JSON object.

**Definition of Done (DoD):**
- [ ] Ability to capture a 5-second slider drag.
- [ ] Export a valid `KinematicProfile` containing mean ($\mu$) and standard deviation ($\sigma$) for velocity, acceleration, and jerk.

### Phase 2: The Statistical Profile Schema
The `KinematicProfile` must be a structured JSON object. Implement this exact schema:

```json
{
  "metadata": { "version": "1.0", "captured_at": "ISO8601" },
  "macro_motion": {
    "bezier_control_points_dist": { "mu": 0.5, "sigma": 0.1 },
    "path_curvature_mean": 0.12,
    "path_curvature_std": 0.03
  },
  "kinematics": {
    "velocity": { "mu": 150.0, "sigma": 25.0 },
    "acceleration": { "mu": 10.0, "sigma": 5.0 },
    "jerk": { "mu": 2.0, "sigma": 1.0 }
  },
  "noise": {
    "jitter_amplitude_mu": 0.5,
    "jitter_amplitude_sigma": 0.1,
    "temporal_jitter_ms_mu": 15,
    "temporal_jitter_ms_sigma": 5
  }
}
```

### Phase 3: The Generative Motion Engine (`PIE-Core`)
The core algorithm that synthesizes movement from a profile.

**Mathematical Implementation Steps:**
1.  **Path Generation**: 
    - Select two random points $A$ (start) and $B$ (end).
    - Generate two control points $C_1, C_2$ using the `macro_motion.bezier_control_points_dist` distribution.
    - Calculate the Cubic Bezier path $P(t)$.
2.  **Velocity Mapping (The "Human Curve")**:
    - Map the parameter $t \in [0, 1]$ to a time-domain $T$ using a non-linear function.
    - The velocity profile must follow a **Gaussian-smoothed bell curve**: slow start $\to$ peak velocity at $t=0.5$ $\to$ slow end.
    - Sample velocities from the `kinematics.velocity` distribution.
3.  **Stochastic Injection**:
    - **Spatial**: For every point in the path, add a displacement vector $\vec{\epsilon}$ where $\epsilon \sim \mathcal{N}(0, \text{jitter\_amplitude})$.
    - **Temporal**: Instead of fixed steps, use `timestamp += $\text{Normal}(\mu_{temp}, \sigma_{temp})$`.

**Definition of Done (DoD):**
- [ ] A function `generate_manifest(profile, start_coord, end_coord)` returns an array of `{x, y, t}`.
- [ ] The output path, when plotted, shows a smooth arc with a non-constant velocity profile.

### Phase 4: Verification & Testing (`PIE-Lab`)
Verification must be both visual and functional.

**Implementation Requirements:**
- **Visualizer**: A tool to plot the $x/y$ path and the $v/a/j$ (velocity/acceleration/jerk) curves over time.
- **Automated Challenger**: A Playwright/Patchright script that:
    1. Loads a known CAPTCHA (e.g., a local test page or a sandbox DataDome environment).
    2. Injects the generated manifest via `page.mouse.move/down/up`.
    3. Checks the DOM for the "Success/Verified" signal.

**Definition of Done (DoD):**
- [ ] 10/10 generated paths pass the visual "human-looking" check.
- [ ] The agent can successfully pass a simulated DataDome challenge using a generated manifest.

### Phase 5: Consumer Package (`PIE-Driver`)
The library interface.

**Contract Requirements:**
- **Interface**: Provide a high-level class `PIEDriver`.
- **Primary Method**: `async dragElement(page, selector, target_offset)`.
- **Internal Logic**: The driver must:
    1. Find the selector.
    2. Calculate the current position of the handle.
    3. Call `PIE-Core` to generate a manifest from the current profile to the target.
    4. Execute the manifest using low-level `page.mouse` calls.

---

## 3. Failure Modes to Avoid (The "Anti-Bot" Guardrails)

- **NO Straight Lines**: If the path is a straight line, the engine is broken.
- **NO Constant Velocity**: If $v(t)$ is a constant, the engine is broken.
- **NO Deterministic Jitter**: If the "random" noise is the same for two different runs of the same profile, the PRNG (Pseudo-Random Number Generator) is improperly seeded.
- **NO Integer-Only Movement**: The engine must support sub-pixel precision in its math to avoid "stepping" patterns.
