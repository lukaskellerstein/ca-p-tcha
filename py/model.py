"""The local model, via the LiteLLM gateway (spec 02 §4.1).

The deepagents lessons point ChatOpenAI straight at LMStudio; Experiment 02 goes
through LiteLLM instead, so runs inherit its budgets, fallbacks and spend logs.

Two facts the gateway config (ai-gateway/litellm/config.yaml) forces on us:
  - Call the ALIAS, never a model name.
  - The local model is a REASONING model whose content shares the token budget
    with reasoning tokens, and agent-scale prompts need minutes of prompt
    processing — hence the generous max_tokens and the long timeout.
"""

import os

from langchain_openai import ChatOpenAI


def get_model(temperature: float = 0.0) -> ChatOpenAI:
    return ChatOpenAI(
        base_url=os.environ.get("LITELLM_BASE_URL", "http://localhost:24000/v1"),
        api_key=os.environ.get("LITELLM_MASTER_KEY", "sk-litellm-master"),
        model=os.environ.get("PIE_AGENT_MODEL", "local-31b"),
        temperature=temperature,
        max_tokens=4096,  # reasoning + tool-call JSON + content share this budget
        timeout=3600,  # agent-scale prompts: minutes of prompt processing (config header)
    )
