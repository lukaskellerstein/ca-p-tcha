"""The deep agent factory (spec 02 §4).

Thin wrapper over deepagents' single entry point. The *tools* it receives are
already filtered per arm (tools.py), so the seam is enforced before the agent is
built — the factory itself stays challenge-agnostic.
"""

from pathlib import Path

from deepagents import create_deep_agent

PROMPTS = Path(__file__).resolve().parent / "prompts"


def read_prompt(name: str) -> str:
    return (PROMPTS / name).read_text()


def build_agent(model, tools, system_prompt: str):
    return create_deep_agent(model=model, tools=tools, system_prompt=system_prompt)


def build_delegating_agent(
    model,
    deliver_tools: list,
    delegate_prompt: str,
    perceive_tools: list,
    perceive_prompt: str,
):
    """An agent that delegates *seeing* to a subagent and only delivers (§4.2).

    Two things this buys, in order of importance to the measurement:

    - **The seam becomes structural.** The subagent holds no action tool and the
      orchestrator holds no perception tool, so neither can quietly do the other's
      job — the split stops depending on the prompt asking nicely.
    - **Context isolation.** A screen dump is hundreds of lines of element boxes.
      Spent inside the subagent's own window, it never reaches the orchestrator,
      whose context then holds a decision rather than a transcript of looking.
    """
    return create_deep_agent(
        model=model,
        tools=deliver_tools,
        system_prompt=delegate_prompt,
        subagents=[
            {
                "name": "perceive",
                "description": (
                    "Looks at the current challenge and reports the exact pointer action "
                    "that solves it, with coordinates. Cannot act — it only sees."
                ),
                "system_prompt": perceive_prompt,
                "tools": perceive_tools,
                "model": model,
            }
        ],
    )
