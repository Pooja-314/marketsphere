"""Versioned prompt registry. Prompts live in prompts/*.yaml (reviewed via PR, with owner + rationale + changelog).
The active version is configuration (PROMPT_VERSION); rollback = point the env var at the previous approved id."""
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import yaml

PROMPT_DIR = Path(__file__).resolve().parents[2] / "prompts"
REQUIRED = {"id", "version", "owner", "status", "rationale", "system", "user_template", "max_output_tokens", "changelog"}


@dataclass(frozen=True)
class Prompt:
    id: str
    version: str
    owner: str
    status: str
    system: str
    user_template: str
    max_output_tokens: int
    temperature: float

    def render(self, **kw: str) -> list[dict]:
        return [{"role": "system", "content": self.system.strip()}, {"role": "user", "content": self.user_template.format(**kw).strip()}]


@lru_cache
def registry() -> dict[str, Prompt]:
    out = {}
    for f in sorted(PROMPT_DIR.glob("*.yaml")):
        d = yaml.safe_load(f.read_text())
        missing = REQUIRED - d.keys()
        if missing:
            raise ValueError(f"{f.name} missing fields {sorted(missing)}")
        out[d["id"]] = Prompt(d["id"], d["version"], d["owner"], d["status"], d["system"], d["user_template"], int(d["max_output_tokens"]), float(d.get("temperature", 0.2)))
    return out


def get_prompt(prompt_id: str) -> Prompt:
    reg = registry()
    if prompt_id not in reg:
        raise KeyError(f"unknown prompt version {prompt_id}; available: {sorted(reg)}")
    p = reg[prompt_id]
    if p.status not in {"approved", "active"}:
        raise ValueError(f"prompt {prompt_id} is {p.status}; only approved prompts can be served")
    return p
