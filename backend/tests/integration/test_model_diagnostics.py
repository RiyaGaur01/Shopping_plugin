import asyncio

from app.ai.model_diagnostics import model_health, provider_is_configured
from app.config import Settings, get_settings
from pydantic import SecretStr
from shopping_ai.benchmark import FIXED_BRAIN_BENCHMARK, expected_output
from shopping_ai.brain import BrainModelOutput


def test_model_health_separates_mock_mode_from_configured_but_unprobed_provider():
    mock = Settings(_env_file=None, AI_RUNTIME_PROVIDER="mock", AI_RUNTIME_ENABLED=False)
    report = asyncio.run(model_health(mock, run_live=False, run_benchmark=False))
    assert report.status == "mock_mode"
    assert report.provider_configured is False
    assert report.provider_selected is False
    assert report.runtime_enabled is False
    assert report.provider_reachable is None

    configured = Settings(
        _env_file=None,
        AI_RUNTIME_PROVIDER="chat",
        AI_REASONING_ENDPOINT="https://reasoner.example/v1/chat/completions",
        AI_REASONING_MODEL="reasoner",
    )
    assert provider_is_configured(configured) is True
    report = asyncio.run(model_health(configured, run_live=False, run_benchmark=False))
    assert report.status == "configured_not_probed"
    assert report.provider_configured is True
    assert report.provider_selected is True
    assert report.provider_reachable is None
    assert report.structured_response_valid is None
    assert report.live_calls_made is False


def test_model_health_refuses_an_underbudgeted_live_benchmark_before_any_provider_call():
    settings = Settings(
        _env_file=None,
        AI_RUNTIME_PROVIDER="chat",
        AI_REASONING_ENDPOINT="https://reasoner.example/v1/chat/completions",
        AI_REASONING_MODEL="reasoner",
        AI_DEVELOPER_LIVE_MODEL_TESTS_ENABLED=True,
        AI_DEVELOPER_LIVE_BENCHMARKS_ENABLED=True,
        AI_DEVELOPER_LIVE_BENCHMARK_MAX_REQUESTS=20,
    )
    report = asyncio.run(model_health(settings, run_live=True, run_benchmark=True))

    assert report.status == "benchmark_limits_too_low"
    assert report.live_calls_made is False
    assert report.provider_reachable is None


def test_model_health_distinguishes_reachable_schema_and_benchmark_with_a_fake_adapter(
    monkeypatch,
):
    from app.ai import model_diagnostics

    class FakeAdapter:
        def __init__(self, *_args, **_kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return None

        async def plan_brain(self, request):
            if request.message.startswith("Developer health probe"):
                return BrainModelOutput(intent="unknown", next_action="none")
            return expected_output(
                next(
                    case
                    for case in FIXED_BRAIN_BENCHMARK
                    if case.input == request.message
                )
            )

    monkeypatch.setattr(model_diagnostics, "ChatProvider", FakeAdapter)
    settings = Settings(
        _env_file=None,
        AI_RUNTIME_PROVIDER="chat",
        AI_REASONING_ENDPOINT="https://reasoner.example/v1/chat/completions",
        AI_REASONING_MODEL="reasoner",
        AI_DEVELOPER_LIVE_MODEL_TESTS_ENABLED=True,
        AI_DEVELOPER_LIVE_BENCHMARKS_ENABLED=True,
    )
    report = asyncio.run(model_health(settings, run_live=True, run_benchmark=True))

    assert report.provider_configured is True
    assert report.provider_reachable is True
    assert report.structured_response_valid is True
    assert report.status == "benchmark_passed"
    assert report.benchmark.passed == report.benchmark.total == 23
    assert report.live_calls_made is True
    assert report.live_request_count == 21
    assert report.output_tokens_per_request == 400
    assert report.maximum_diagnostic_output_tokens == 8_400


def test_developer_model_health_route_requires_a_separate_enabled_token(
    client, auth_headers, monkeypatch
):
    from app.routers import runtime as runtime_router

    settings = get_settings()
    monkeypatch.setattr(settings, "AI_DEVELOPER_DIAGNOSTICS_ENABLED", True)
    monkeypatch.setattr(
        settings, "AI_DEVELOPER_DIAGNOSTIC_TOKEN", SecretStr("diagnostic-test-token")
    )
    monkeypatch.setattr(runtime_router, "get_settings", lambda: settings)

    blocked = client.post(
        "/v1/ai/developer/model-health", headers=auth_headers, json={}
    )
    assert blocked.status_code == 403

    allowed = client.post(
        "/v1/ai/developer/model-health",
        headers=auth_headers
        | {"X-Saarthi-Developer-Diagnostic": "diagnostic-test-token"},
        json={},
    )
    assert allowed.status_code == 200
    assert allowed.json()["status"] == "mock_mode"
    assert allowed.json()["live_calls_made"] is False
