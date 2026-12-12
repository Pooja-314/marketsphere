"""Embedding providers behind one interface. 'hash' is a deterministic local embedder (feature hashing over word
unigrams/bigrams and character trigrams) so retrieval works offline and tests are reproducible. 'openai' calls any
OpenAI-compatible /embeddings endpoint with dimensions=EMBEDDING_DIM, bounded retries and timeouts."""
import asyncio
import hashlib
import math
import re

import httpx

from app.config import Settings, get_settings

STOP = set("a an and are as at be by for from has have how i in is it its of on or our the this to was what when where which who will with you your can do does my me we".split())


class ProviderThrottled(Exception):
    pass


class HashEmbedder:
    name = "hash-v1"

    def __init__(self, dim: int = 256):
        self.dim = dim

    def _features(self, text: str) -> dict[str, float]:
        words = [w for w in re.findall(r"[a-z0-9]+", text.lower()) if w not in STOP]
        stems = [w[:-1] if len(w) > 4 and w.endswith("s") else w for w in words]
        feats: dict[str, float] = {}
        for w in stems:
            feats["w:" + w] = feats.get("w:" + w, 0) + 1.0
            for i in range(len(w) - 2):
                feats["c:" + w[i:i + 3]] = feats.get("c:" + w[i:i + 3], 0) + 0.25
        for a, b in zip(stems, stems[1:], strict=False):
            feats[f"b:{a}_{b}"] = feats.get(f"b:{a}_{b}", 0) + 0.5
        return feats

    def embed_one(self, text: str) -> list[float]:
        v = [0.0] * self.dim
        for f, tf in self._features(text).items():
            h = int.from_bytes(hashlib.blake2b(f.encode(), digest_size=8).digest(), "big")
            weight = 1 + math.log(tf) if tf >= 1 else tf
            v[h % self.dim] += weight if (h >> 63) & 1 else -weight
        n = math.sqrt(sum(x * x for x in v)) or 1.0
        return [x / n for x in v]

    async def embed(self, texts: list[str]) -> list[list[float]]:
        return [self.embed_one(t) for t in texts]


class OpenAIEmbedder:
    def __init__(self, s: Settings):
        self.s = s
        self.name = f"openai:{s.embedding_model}:{s.embedding_dim}"

    async def embed(self, texts: list[str]) -> list[list[float]]:
        async with httpx.AsyncClient(base_url=self.s.llm_base_url, timeout=self.s.llm_timeout_seconds) as client:
            for attempt in range(4):
                r = await client.post("/embeddings", headers={"Authorization": f"Bearer {self.s.llm_api_key.get_secret_value()}"},
                                      json={"model": self.s.embedding_model, "input": texts, "dimensions": self.s.embedding_dim})
                if r.status_code == 429 or r.status_code >= 500:
                    if attempt == 3:
                        raise ProviderThrottled(f"embedding provider status {r.status_code}")
                    await asyncio.sleep(min(8, 0.5 * 2 ** attempt))
                    continue
                r.raise_for_status()
                return [d["embedding"] for d in sorted(r.json()["data"], key=lambda d: d["index"])]
        raise ProviderThrottled("unreachable")


def get_embedder(s: Settings | None = None):
    s = s or get_settings()
    return OpenAIEmbedder(s) if s.embedding_provider == "openai" else HashEmbedder(s.embedding_dim)


def to_pgvector(v: list[float]) -> str:
    return "[" + ",".join(f"{x:.6f}" for x in v) + "]"
