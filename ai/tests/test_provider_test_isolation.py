"""Regression coverage for standalone AI pytest provider isolation."""

import os

from shopping_ai import AIConfig


def test_ordinary_ai_pytest_forces_the_legacy_provider_to_mock():
    assert os.environ.get("SAARTHI_ALLOW_LIVE_PROVIDER_TESTS") != "true"
    assert os.environ["AI_PROVIDER"] == "mock"
    assert AIConfig.from_env().provider == "mock"
