---
description: "Reference: Code quality standards — SOLID, KISS, DRY, error handling, anti-patterns"
---

# Reference: Code Quality

Write code that is **simple, maintainable, and production-ready**. Prioritize
clarity over cleverness.

## Principles

1. **Simplicity First** (KISS)
2. **Consistency** in tech stack
3. **Maintainability** over cleverness
4. **DRY** — eliminate duplication
5. **YAGNI** — don't add speculative features
6. **SOLID** — Single Responsibility, Open/Closed, Liskov Substitution,
   Interface Segregation, Dependency Inversion

## Code Organization

- Keep functions small (< 20 lines ideally, < 100 lines max)
- One level of abstraction per function
- Use meaningful, pronounceable names
- Self-documenting code; comments explain "why", not "what"
- Prefer composition over inheritance

## Error Handling

- Fail fast and explicitly
- Use typed errors/exceptions with clear messages
- Never silently ignore errors
- Validate inputs at system boundaries

## Anti-Patterns to Avoid

- No commented-out code "just in case"
- No TODO comments
- No copy-paste instead of abstracting
- No premature optimization
- No over-engineering simple solutions
- No ignoring compiler/linter warnings

## Formatting and linting

This machine runs "no config, no tool": a formatter or linter acts on this repo
only if the repo carries that tool's own config file. If `:w` changes nothing and
the gutter stays empty, the marker file is missing — not the editor broken.

This repo carries exactly **two** marker files, so exactly two of the machine's
tools are live here:

| Marker at repo root | Turns on | Acts on |
|:--|:--|:--|
| `biome.jsonc` | biome | `*.ts` `*.tsx` `*.js` `*.jsx` `*.json` — format **and** lint |
| `.markdownlint-cli2.yaml` | markdownlint-cli2 | `*.md` — including `docs/my-specs/` and `docs/thesis/` |

`nvim-tools` also runs `tsc` here. Everything else — ruff, golangci-lint, shfmt,
shellcheck, hadolint, basedpyright — reports `gated-off`, because this repo
carries no `ruff.toml`, `.golangci.yml`, `.editorconfig`, `.shellcheckrc` or
`.hadolint.yaml`. That is the contract working, not a fault: adding one of those
files is how you would turn its tool on, and deleting a marker is the intended
way to opt back out.

Prettier is **not installed on this machine**, and no formatting script belongs
in a manifest — formatting runs in the editor and in `nvim-tools`.

**eslint is the documented exception, and only for architecture.** This repo
carries eslint 9 + typescript-eslint 8 as a local devDependency behind
`npm run lint`, because `eslint.config.js` enforces the `@pie/core` ↔ `@pie/lab`
dependency direction and the ban on `Math.random()` — rules biome cannot express,
guarding the constraints most likely to be violated silently. Biome still owns
formatting and style lint. Do not widen eslint's remit, and do not add prettier.
[`10-tech-stack.md`](10-tech-stack.md)

The contract, and the skill that applies it, are in mac-setup:
`projects/tooling.md` and `/lint-format-lsp`.
