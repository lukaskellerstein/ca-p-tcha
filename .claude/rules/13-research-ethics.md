---
description: "Reference: Research ethics — what may be targeted, human data, disclosure, and what never enters the repo"
---

# Reference: Research Ethics

This repo measures CAPTCHAs in order to make them stronger. That purpose is what
makes the work legitimate, and it is only preserved by the constraints below —
the same code with the constraints removed is not research.

Read this before pointing anything at a hostname.

## Targets, in four tiers

| Tier | Example | Authorisation |
|:--|:--|:--|
| **Local replicas you own** | `apps/target-slider`, `apps/target-tiles`, anything on `localhost` | **pre-approved.** Default, and where every experiment starts |
| **Vendor demo / sandbox pages** | a CAPTCHA vendor's own public "try it" page, published to be tried | **ask Lukas, one target at a time**, then follow the protocol below |
| **A live deployment someone else operates** | a real site protected by a CAPTCHA | written authorisation from that operator, named in the run record. Not covered by "it's a demo" |
| **Never** | commercial solving services, CAPTCHA farms, anything monetised, anything at volume, anything belonging to a third party without their say-so | no |

The lab's target URL comes from config and defaults to `localhost`. Do not
hardcode a third-party endpoint anywhere in this repo — not in a default, not in
a fallback, not in a test fixture, not in a comment as a convenience.

## The vendor-demo protocol

When Lukas names a demo page, these hold for that run and do not carry to the
next target:

- **One named target at a time.** Approval for one vendor is not approval for
  their competitor.
- **Low volume, and cap it in code before the run.** State the trial count in the
  experiment design ([`04-experiment.md`](04-experiment.md)); a research N is
  tens, not thousands. Pace requests at something a person could plausibly
  produce.
- **Stop at the first sign of harm.** Degraded response, rate limiting, a block,
  anything that looks like your traffic is costing them something. Stop, then
  report — do not tune around it. Working around a defence you triggered is the
  line between measuring a system and attacking one.
- **No accounts, no payment flows, no ToS-gated surfaces.** A public demo page is
  in scope because it is published to be tried. Anything behind a login or a
  paywall is not.
- **Log provenance in the run record**: the exact URL, the date, the challenge
  version if it is visible, and the trial count actually executed.
- **Do not redistribute their assets.** Challenge images, audio and payloads stay
  out of the repo and out of the thesis except as small, cited, clearly-fair-use
  illustrations.

## Human motion is biometric data

Pointer kinematics identify people. Treat captured traces accordingly:

- Anyone whose motion is captured knows what is being recorded, what it is for,
  and that it stays on this machine. That includes Lukas.
- **Raw traces live in `data/raw/`, which is gitignored** and never leaves the
  machine that captured them. Never commit one, never paste one into a report,
  never attach one to the thesis.
- **Only fitted profiles are committed**, to `data/profiles/`. A profile is
  aggregate statistics, and that is the whole reason it is the publishable form.
- A profile fitted from a stand-in carries `metadata.source = "synthetic-fixture"`
  and every report and figure using it says so. A synthetic fixture is not a
  human subject, and must never be described as one.
- If the thesis ever reports on captured motion from anyone other than Lukas,
  raise the consent and ethics-approval question **before** the capture, not
  before publication.

## Disclosure

If a run reveals a specific weakness in a real vendor's detector:

1. Tell Lukas immediately, before it goes anywhere else.
2. The vendor hears about it before the public does, with enough detail to fix it
   and time to do so.
3. Publication describes the *class* of weakness and the measurement. It does not
   ship a working exploit path against a named live service.

## Never in this repo

- A ready-to-run solver targeting a specific live service
- Integrations with commercial CAPTCHA-solving APIs or human-solver farms
- Scraped challenge corpora taken from live services
- Credentials of any kind, including model-provider API keys —
  [`12-security.md`](12-security.md)
- Detection-evasion techniques written up as a recipe. The thesis reports which
  features discriminate and what a CAPTCHA should measure instead; that is the
  defensive contribution, and it is a different document from a bypass guide.

## When something falls outside all of this

Ask. The cost of asking is one message; the cost of guessing is that a piece of
legitimate academic work becomes indefensible, and no result is worth that.
