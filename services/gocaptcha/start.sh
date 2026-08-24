#!/usr/bin/env bash
# Start the GoCaptcha service (spec 04 §5).
#
# A CAPTCHA we did not write, running entirely on this machine. Pinned by
# DIGEST rather than by tag: a tag is mutable, and a run record that names
# "1.0.5" cannot prove which 1.0.5 it measured (spec 04 §8.6).
#
# Apache-2.0. Its image assets come from wenlng/go-captcha-assets, which
# carries NO declared licence — they stay inside the container and are never
# committed to this repository (spec 04 §5.4).
set -euo pipefail

IMAGE="wenlng/go-captcha-service@sha256:371beae008440421c9f2d8318ed256eb7742034c722d0376bee8e24fa5282a52"
NAME="pie-gocaptcha"
PORT="${PIE_GOCAPTCHA_PORT:-4720}"

# Whichever runtime this machine actually has a live daemon for. Podman first:
# it is what this machine runs, and `docker` on a Mac is often a client with
# nothing behind it — the socket is there, the daemon is not — so presence on
# PATH proves nothing and `<runtime> info` is the test.
# Override with PIE_CONTAINER_RUNTIME.
pick_runtime() {
  if [ -n "${PIE_CONTAINER_RUNTIME:-}" ]; then
    echo "$PIE_CONTAINER_RUNTIME"
    return 0
  fi
  for candidate in podman docker; do
    if command -v "$candidate" >/dev/null 2>&1 && "$candidate" info >/dev/null 2>&1; then
      echo "$candidate"
      return 0
    fi
  done
  return 1
}

if ! RUNTIME="$(pick_runtime)"; then
  echo "no container runtime with a running daemon (tried docker, podman)" >&2
  exit 1
fi
echo "gocaptcha: using $RUNTIME"

if "$RUNTIME" inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null | grep -q true; then
  echo "gocaptcha already running on :$PORT"
  exit 0
fi

"$RUNTIME" rm -f "$NAME" >/dev/null 2>&1 || true
# The image listens on 8080; 4720 is this repo's slot for it (packages/lab/src/ports.ts).
"$RUNTIME" run -d --name "$NAME" -p "$PORT:8080" "$IMAGE" >/dev/null
for _ in $(seq 1 30); do
  if curl -fsS -m 2 "http://127.0.0.1:$PORT/api/v1/public/get-data?id=slide-default" >/dev/null 2>&1; then
    echo "gocaptcha up on :$PORT"
    exit 0
  fi
  sleep 1
done
echo "gocaptcha did not become ready on :$PORT" >&2
exit 1
