from functools import lru_cache
from typing import Literal

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """All configuration is external (env). Secrets are SecretStr so they never appear in logs/reprs."""
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    environment: str = Field("development", alias="NODE_ENV")
    database_url: str = Field("postgres://postgres:postgres@localhost:5432/marketsphere", alias="DATABASE_URL")
    service_token: SecretStr = Field(SecretStr("internal-dev-token-0123456789abc"), alias="AI_SERVICE_TOKEN")
    api_base_url: str = Field("http://localhost:4000/api/v1", alias="API_INTERNAL_URL")

    llm_provider: Literal["mock", "openai"] = Field("mock", alias="LLM_PROVIDER")
    llm_base_url: str = Field("https://api.openai.com/v1", alias="LLM_BASE_URL")
    llm_api_key: SecretStr = Field(SecretStr(""), alias="LLM_API_KEY")
    llm_model: str = Field("gpt-4o-mini", alias="LLM_MODEL")
    llm_timeout_seconds: float = Field(20.0, alias="LLM_TIMEOUT_SECONDS")
    llm_max_tokens: int = Field(600, alias="LLM_MAX_TOKENS")
    llm_max_concurrency: int = Field(8, alias="LLM_MAX_CONCURRENCY")
    embedding_provider: Literal["hash", "openai"] = Field("hash", alias="EMBEDDING_PROVIDER")
    embedding_model: str = Field("text-embedding-3-small", alias="EMBEDDING_MODEL")
    embedding_dim: int = Field(256, alias="EMBEDDING_DIM")
    prompt_version: str = Field("support-assistant@v2", alias="PROMPT_VERSION")
    agent_prompt_version: str = Field("return-agent@v1", alias="AGENT_PROMPT_VERSION")
    daily_token_budget: int = Field(200_000, alias="AI_DAILY_TOKEN_BUDGET")
    rate_limit_per_minute: int = Field(30, alias="AI_RATE_LIMIT_PER_MINUTE")
    retrieval_min_score: float = Field(0.15, alias="RETRIEVAL_MIN_SCORE")


@lru_cache
def get_settings() -> Settings:
    return Settings()
