"""What a run has to pin down about itself (spec 02 §7.3).

PIE is reproducible from a seed; a model is not. So everything a seed would
otherwise fix gets *recorded* instead — which weights answered, at what
quantization and context length, against which commit of the target. A rate
without that is a number nobody can defend later, including whoever produced it.

Everything here is best-effort and local: a probe that cannot reach LM Studio
returns None rather than failing the run, and says so in the record instead of
leaving a plausible-looking gap.
"""

import os
import subprocess
from pathlib import Path

import httpx

# LM Studio's own REST API, on this machine. LiteLLM answers with the ALIAS it
# was called by ("local-31b"), which is a route, not a version — the weights
# behind it can change without the alias moving.
LMSTUDIO_URL = os.environ.get("PIE_LMSTUDIO_URL", "http://localhost:1234")


def git_revision(repo_root: Path) -> dict:
    """The commit the instrument and the target were at, and whether it was dirty.

    A dirty tree means the commit does not describe what actually ran, so it is
    recorded as a flag rather than quietly ignored.
    """

    def run(*args: str) -> str | None:
        try:
            out = subprocess.run(
                args, cwd=repo_root, capture_output=True, text=True, timeout=10, check=True
            )
            return out.stdout.strip()
        except (subprocess.SubprocessError, OSError):
            return None

    commit = run("git", "rev-parse", "HEAD")
    status = run("git", "status", "--porcelain")
    return {
        "commit": commit,
        "dirty": bool(status) if status is not None else None,
        "branch": run("git", "rev-parse", "--abbrev-ref", "HEAD"),
    }


def lmstudio_loaded() -> list[dict] | None:
    """The weights actually loaded behind the gateway's alias, or None if unknown.

    `loaded_context_length` is worth recording on its own: a JIT load comes back
    at 8192 regardless of what the config promises, which turns every long-prompt
    result into a measurement of truncation.
    """
    try:
        r = httpx.get(f"{LMSTUDIO_URL}/api/v0/models", timeout=5)
        r.raise_for_status()
        return [
            {
                "id": m.get("id"),
                "quantization": m.get("quantization"),
                "loaded_context_length": m.get("loaded_context_length"),
                "max_context_length": m.get("max_context_length"),
            }
            for m in r.json().get("data", [])
            if m.get("state") == "loaded"
        ]
    except Exception:
        return None


def model_provenance(model, temperature: float) -> dict:
    """The model half of the provenance table.

    `alias` is what was called; `served` is filled in after the run from what the
    server said it used. They are different facts and the record keeps both.
    """
    return {
        "alias": getattr(model, "model_name", None) or os.environ.get("PIE_AGENT_MODEL"),
        # The screenshot reader, which need not be the decision model. A run that
        # perceived with a 4b and decided with a 31b is not the same measurement
        # as one that did both with the 31b, and only this line says which it was.
        "vision_alias": os.environ.get("PIE_VISION_MODEL")
        or os.environ.get("PIE_AGENT_MODEL", "local-31b"),
        "base_url": os.environ.get("LITELLM_BASE_URL"),
        "temperature": temperature,
        "max_tokens": getattr(model, "max_tokens", None),
        "served": None,
        "lmstudio_loaded": lmstudio_loaded(),
    }
