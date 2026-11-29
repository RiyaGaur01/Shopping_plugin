"""A provider proposes one decision; it does not execute tools or store state."""

from typing import Literal, Protocol

from shopping_ai.context import BuiltContext
from shopping_ai.models import ModelDecision

ProviderFailureCategory = Literal[
    "rate_limit_or_quota",
    "authentication_or_permission",
    "provider_incompatibility",
    "provider_failure",
    "timeout_or_network",
    "invalid_json",
    "brain_schema_rejection",
    "truncated_output",
    "unexpected_provider_response",
]


class ProviderError(Exception):
    """A redacted provider failure; never attach response body, prompts or secrets."""

    def __init__(
        self,
        code: str,
        *,
        retryable: bool = False,
        category: ProviderFailureCategory | None = None,
        http_status: int | None = None,
        retry_after_seconds: float | None = None,
        validation_paths: tuple[str, ...] = (),
    ):
        super().__init__(code)
        self.code = code
        self.retryable = retryable
        self.category = category
        self.http_status = http_status
        self.retry_after_seconds = retry_after_seconds
        self.validation_paths = validation_paths


class DecisionProvider(Protocol):
    name: str

    async def decide(self, context: BuiltContext) -> ModelDecision: ...
