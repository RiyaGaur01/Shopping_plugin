"""Opt-in model health checks for developers, separate from public capability UI."""

from __future__ import annotations

from app.ai.runtime import reasoning_chat_settings
from app.schemas.model_diagnostics import ModelHealthReport
from shopping_ai.benchmark import FIXED_BRAIN_BENCHMARK, run_brain_benchmark
from shopping_ai.brain import BrainReasoningInput
from shopping_ai.config import AIConfig
from shopping_ai.intents import Requirements
from shopping_ai.providers.base import ProviderError
from shopping_ai.providers.chat import ChatProvider


def provider_is_configured(settings) -> bool:
    """Validate values only. This never contacts an upstream model service."""
    if settings.AI_RUNTIME_PROVIDER != "chat":
        return False
    try:
        configured = reasoning_chat_settings(settings)
    except ValueError:
        return False
    return bool(configured.endpoint and configured.model)


def _report(settings, **values) -> ModelHealthReport:
    """Attach selection state to every result without exposing configuration."""
    return ModelHealthReport(
        provider=settings.AI_RUNTIME_PROVIDER,
        provider_selected=settings.AI_RUNTIME_PROVIDER == "chat",
        runtime_enabled=settings.AI_RUNTIME_ENABLED,
        **values,
    )


def benchmark_limits_are_sufficient(settings) -> bool:
    """Validate the full diagnostic budget before contacting a provider."""
    required_requests = 1 + sum(
        case.simulation == "none" for case in FIXED_BRAIN_BENCHMARK
    )
    return (
        settings.AI_DEVELOPER_LIVE_BENCHMARK_MAX_REQUESTS >= required_requests
        and settings.AI_DEVELOPER_LIVE_BENCHMARK_MAX_TOTAL_OUTPUT_TOKENS
        >= required_requests * settings.AI_DEVELOPER_LIVE_BENCHMARK_MAX_OUTPUT_TOKENS
    )


async def model_health(
    settings, *, run_live: bool, run_benchmark: bool
) -> ModelHealthReport:
    """Probe the configured adapter with a bounded, typed no-action request.

    An endpoint is never contacted unless both the protected route caller and
    ``AI_DEVELOPER_LIVE_MODEL_TESTS_ENABLED`` explicitly opt in.
    """
    provider = settings.AI_RUNTIME_PROVIDER
    if provider == "mock":
        return _report(
            settings,
            provider_configured=False,
            status="mock_mode",
            detail="Mock mode has no hosted reasoning model to probe.",
        )
    if not provider_is_configured(settings):
        return _report(
            settings,
            provider_configured=False,
            status="not_configured",
            detail="No valid hosted Chat Completions reasoning configuration is active.",
        )
    if not run_live:
        return _report(
            settings,
            provider_configured=True,
            status="configured_not_probed",
            detail="Configuration was validated locally; no upstream request was made.",
        )
    if not settings.AI_DEVELOPER_LIVE_MODEL_TESTS_ENABLED:
        return _report(
            settings,
            provider_configured=True,
            status="live_tests_disabled",
            detail="Set the server-only live diagnostic opt-in before making a model request.",
        )
    if run_benchmark and not benchmark_limits_are_sufficient(settings):
        return _report(
            settings,
            provider_configured=True,
            status="benchmark_limits_too_low",
            detail="The configured request or token ceiling cannot cover the fixed benchmark.",
        )
    try:
        adapter_settings = reasoning_chat_settings(settings)
    except ValueError:
        return _report(
            settings,
            provider_configured=False,
            status="configuration_invalid",
            detail="The reasoning endpoint configuration is invalid.",
        )
    config = AIConfig(
        timeout_seconds=min(float(settings.AI_CORE_TIMEOUT_SECONDS), 15.0),
        max_concurrent_calls=1,
        capacity_wait_seconds=1.0,
        max_output_tokens=settings.AI_DEVELOPER_LIVE_BENCHMARK_MAX_OUTPUT_TOKENS,
    )
    probe = BrainReasoningInput(
        conversation_version=0,
        message="Developer health probe. Return no action.",
        confirmed=Requirements(),
        available_capabilities=("verified_ranking",),
    )
    try:
        async with ChatProvider(adapter_settings, config) as adapter:
            await adapter.plan_brain(probe)
            if run_benchmark:
                if not settings.AI_DEVELOPER_LIVE_BENCHMARKS_ENABLED:
                    return _report(
                        settings,
                        provider_configured=True,
                        provider_reachable=True,
                        structured_response_valid=True,
                        live_calls_made=True,
                        live_request_count=1,
                        output_tokens_per_request=config.max_output_tokens,
                        maximum_diagnostic_output_tokens=config.max_output_tokens,
                        status="live_tests_disabled",
                        detail="The probe passed; the separate live benchmark opt-in is disabled.",
                    )
                report = await run_brain_benchmark(
                    adapter,
                    mode="live",
                    timeout_seconds=config.timeout_seconds,
                    max_requests=settings.AI_DEVELOPER_LIVE_BENCHMARK_MAX_REQUESTS - 1,
                    max_output_tokens=settings.AI_DEVELOPER_LIVE_BENCHMARK_MAX_OUTPUT_TOKENS,
                    max_total_output_tokens=(
                        settings.AI_DEVELOPER_LIVE_BENCHMARK_MAX_TOTAL_OUTPUT_TOKENS
                        - settings.AI_DEVELOPER_LIVE_BENCHMARK_MAX_OUTPUT_TOKENS
                    ),
                )
                return _report(
                    settings,
                    provider_configured=True,
                    provider_reachable=True,
                    structured_response_valid=True,
                    benchmark=report,
                    live_calls_made=True,
                    live_request_count=1 + report.usage.executed_model_requests,
                    output_tokens_per_request=config.max_output_tokens,
                    maximum_diagnostic_output_tokens=settings.AI_DEVELOPER_LIVE_BENCHMARK_MAX_TOTAL_OUTPUT_TOKENS,
                    status="benchmark_passed"
                    if report.passed == report.total
                    else "benchmark_failed",
                    detail="Bounded fixed-corpus benchmark completed without executing tools.",
                )
    except ProviderError as error:
        if error.code == "MODEL_INVALID_OUTPUT":
            return _report(
                settings,
                provider_configured=True,
                provider_reachable=True,
                structured_response_valid=False,
                live_calls_made=True,
                live_request_count=1,
                output_tokens_per_request=config.max_output_tokens,
                maximum_diagnostic_output_tokens=config.max_output_tokens,
                status="invalid_structured_response",
                detail="The provider responded, but its structured Brain response was rejected.",
            )
        status = (
            "provider_unreachable"
            if error.code == "MODEL_CONNECTION_ERROR"
            else "provider_rejected_request"
        )
        return _report(
            settings,
            provider_configured=True,
            provider_reachable=status != "provider_unreachable",
            structured_response_valid=None,
            live_calls_made=True,
            live_request_count=1,
            output_tokens_per_request=config.max_output_tokens,
            maximum_diagnostic_output_tokens=config.max_output_tokens,
            status=status,
            detail="The provider did not complete the bounded diagnostic request.",
        )
    return _report(
        settings,
        provider_configured=True,
        provider_reachable=True,
        structured_response_valid=True,
        live_calls_made=True,
        live_request_count=1,
        output_tokens_per_request=config.max_output_tokens,
        maximum_diagnostic_output_tokens=config.max_output_tokens,
        status="probe_passed",
        detail="The provider returned a schema-valid no-action Brain response.",
    )
