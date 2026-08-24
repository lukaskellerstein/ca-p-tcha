# `services/` — third-party CAPTCHAs we did not write

Upstream projects this repository **measures against**, run as standalone
services and reached over HTTP. The precedent is `py/omniparser/`: vendored
software with its own runtime, its own heavy artefacts, and no import
relationship to the TypeScript or Python trees.

## Why they exist

Every challenge under `ts/apps/target-*` is a replica built here, scored by a
detector built here, at a threshold chosen here. Spec 04 §1 is about the
confound that creates: when a family does not flag an agent, there is no way to
tell *"this family does not separate an agent"* from *"we wrote a weak
detector"*.

Measuring against something written by people who deploy it is the only way to
separate those two readings — and it is not hypothetical. Recalibrating our own
detectors to a measured 5% false-positive rate turned three of them
(`grid`, `puzzle`, `rotate`) into rows that no longer catch even a straight
constant-velocity line. An external anchor is what tells you whether the family
or the detector was the problem.

## What is here

| Service | Port | Licence | Modes |
|:--|:--|:--|:--|
| `gocaptcha/` | 4720 | Apache-2.0 | click · slide · drag · rotate |

Ports come from `ts/packages/lab/src/ports.ts`, which is the single source of
truth for everything this repository listens on.

## Running

```bash
./services/gocaptcha/start.sh          # docker, digest-pinned
docker rm -f pie-gocaptcha             # stop
```

## Rules that apply to everything in this directory

- **Zero egress at run time.** These are self-hosted. They are in the same
  authorisation tier as the local replicas precisely because measuring them
  sends no traffic to anybody (`.claude/rules/13-research-ethics.md`). The
  vendor-hosted tier — reCAPTCHA, hCaptcha, Turnstile — is spec 04 §6, is off by
  default, and needs Lukas' per-vendor authorisation in writing.
- **Nothing upstream is committed.** No vendored source, no images, no fonts.
  `gocaptcha`'s image assets come from `wenlng/go-captcha-assets`, which carries
  **no declared licence** — they stay inside the container. Spec 03 §0's rule
  that no third-party imagery enters this repository is unweakened.
- **Pinned by digest, not by tag.** A tag is mutable; a run record naming
  "1.0.5" cannot prove which 1.0.5 it measured. The digest is in `start.sh` and
  travels into the run record as `thirdparty_version` (spec 04 §8.6).
- **Their verdict is not our verdict.** A third-party row carries
  `verdictSource: 'thirdparty-local'` and `features: null`: they publish a
  decision, not a feature vector. The offline discriminator remains the only
  feature-level instrument for those rows, and it scores *our delivered motion*,
  never their detector (spec 04 §7).

## GoCaptcha — the API, read from source rather than guessed

Verified against `internal/server/http_handler.go` and `internal/logic/*.go` at
`master`, and against the running container:

```text
GET  /api/v1/public/get-data?id=<challenge-id>
     -> { code, message, data: { captcha_key, master_image_base64,
                                 thumb_image_base64, master_width, ... } }
POST /api/v1/public/check-data   { id, captchaKey, value }
     -> { code, message, data: "ok" | "failure" }
```

The challenge ids are **not** guessable — only the click family carries the
`-ch` suffix:

| Mode | id | `value` encoding |
|:--|:--|:--|
| click | `click-default-ch` (also `click-dark-ch`, `…-en`) | `"x1,y1,x2,y2,…"` |
| slide | `slide-default` | `"x,y"` |
| drag | `drag-default` | `"x,y"` |
| rotate | `rotate-default` | a plain integer angle |
| click-shape | `click-shape-default` | `"x1,y1,…"` |

Two behaviours worth knowing before reading any rate from it:

- **Slide tolerance is 4 px**, hard-coded (`slide.Validate(sx, sy, dct.X, dct.Y, 4)`).
  Tighter than our own `/puzzle` at its `standard` rung (±5 px), so the two are
  not directly comparable without saying so.
- **A wrong answer burns the challenge.** `CheckData` sets `Status = 2` on
  failure and every later attempt on that `captchaKey` returns false. Ours allow
  retries; theirs do not, and a trial that retries is measuring something else.
