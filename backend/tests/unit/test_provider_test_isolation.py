"""Regression coverage for pytest's hosted-provider isolation boundary."""

import asyncio
import os

from app.ai import runtime as runtime_module
from app.ai.mock import MockProvider
from app.ai.model_diagnostics import provider_is_configured
from app.ai.runtime import configured_runtime
from app.config import get_settings
from app.deps import create_ai_provider


def test_ordinary_pytest_forces_mock_providers_despite_environment_configuration():
    """The test bootstrap wins over values loaded from backend/.env."""
    settings = get_settings()

    assert os.environ.get("SAARTHI_ALLOW_LIVE_PROVIDER_TESTS") != "true"
    assert settings.AI_PROVIDER == "mock"
    assert settings.AI_RUNTIME_PROVIDER == "mock"
    assert settings.AI_DEVELOPER_DIAGNOSTICS_ENABLED is False
    assert settings.AI_DEVELOPER_LIVE_MODEL_TESTS_ENABLED is False
    assert settings.AI_DEVELOPER_LIVE_BENCHMARKS_ENABLED is False
    assert provider_is_configured(settings) is False
    assert isinstance(create_ai_provider(), MockProvider)


def test_default_test_runtime_never_constructs_a_hosted_chat_adapter(monkeypatch):
    """A failing constructor makes an accidental hosted-provider path visible."""
    constructed = []

    class HostedAdapterMustNotBeConstructed:
        def __init__(self, *_args, **_kwargs):
            constructed.append(True)
            raise AssertionError("ordinary pytest attempted to select a hosted provider")

    monkeypatch.setattr(runtime_module, "ChatProvider", HostedAdapterMustNotBeConstructed)

    async def scenario():
        async with configured_runtime(get_settings()) as runtime:
            assert runtime is not None

    asyncio.run(scenario())
    assert constructed == []
