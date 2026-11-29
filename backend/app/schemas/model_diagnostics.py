"""Developer-only reasoning provider diagnostic wire contracts."""

from typing import Literal

from pydantic import Field, model_validator
from shopping_ai.benchmark import BenchmarkReport
from shopping_ai.models import Contract


class ModelHealthRequest(Contract):
    # Defaults perform configuration inspection only: no upstream model request.
    run_live: bool = False
    run_benchmark: bool = False

    @model_validator(mode="after")
    def benchmark_requires_live_probe(self):
        if self.run_benchmark and not self.run_live:
            raise ValueError("A benchmark requires an explicit live model probe")
        return self


class ModelHealthReport(Contract):
    provider: Literal["mock", "chat", "local"]
    provider_selected: bool
    runtime_enabled: bool
    provider_configured: bool
    provider_reachable: bool | None = None
    structured_response_valid: bool | None = None
    benchmark: BenchmarkReport | None = None
    live_calls_made: bool = False
    live_request_count: int = Field(default=0, ge=0)
    output_tokens_per_request: int | None = Field(default=None, ge=0)
    maximum_diagnostic_output_tokens: int | None = Field(default=None, ge=0)
    status: Literal[
        "mock_mode",
        "not_configured",
        "configuration_invalid",
        "configured_not_probed",
        "live_tests_disabled",
        "benchmark_limits_too_low",
        "provider_unreachable",
        "provider_rejected_request",
        "invalid_structured_response",
        "probe_passed",
        "benchmark_passed",
        "benchmark_failed",
    ]
    detail: str = Field(max_length=240)
