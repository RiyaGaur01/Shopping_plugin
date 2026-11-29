# Direct repository tests use the same isolated runner entry point.
# ruff: noqa: E402
import asyncio
import json
import sys
from pathlib import Path

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import run
from seed import SEED, Example, validate_seed

from shopping_ai.config import AIConfig
from shopping_ai.providers.chat import ChatProvider, ChatSettings


def test_corpus_and_family_disjoint_seed():
    run.validate_corpus()
    assert validate_seed() == {"train": 8, "validation": 3, "holdout": 3}
    for row in SEED:
        assert Example.model_validate_json(row.model_dump_json()) == row


def test_live_requires_independent_authorization():
    with pytest.raises(ValueError, match="authorize"):
        run.live_config(False)


def test_offline_never_loads_settings_or_provider(tmp_path, monkeypatch):
    def forbidden(*args, **kwargs):
        raise AssertionError("Offline must not load credentials or contact provider")

    monkeypatch.setattr(run, "live_config", forbidden)
    monkeypatch.setattr(run, "ChatProvider", forbidden)
    path = tmp_path / "offline.json"
    asyncio.run(run.main(["--output", str(path)]))
    result = json.loads(path.read_text())
    assert result["summary"]["attempted"] == 0
    with pytest.raises(ValueError, match="historical"):
        asyncio.run(run.main(["--output", str(path)]))


def evaluate_response(response, cases):
    count = []

    def handler(request):
        count.append(request)
        return response

    async def execute():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            async with ChatProvider(
                ChatSettings(endpoint="https://test.invalid/chat/completions", model="fake"),
                AIConfig(max_output_tokens=400),
                client=client,
            ) as provider:
                return await run.evaluate(provider, cases=cases)

    return asyncio.run(execute()), count


def test_real_adapter_fake_transport_and_memory_guard():
    payload = {
        "intent": "correction",
        "next_action": "none",
        "inferred_updates": {"colour": "blue"},
    }
    response = httpx.Response(
        200,
        json={
            "choices": [{"finish_reason": "stop", "message": {"content": json.dumps(payload)}}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 20, "total_tokens": 30},
        },
    )
    rows, calls = evaluate_response(response, [run.CASES[3]])
    assert len(calls) == 1
    assert rows[0]["layer"] == "model_scoring"  # prompt delegates corrections to runtime
    assert rows[0]["confirmed_preserved"]
    assert rows[0]["output"]["inferred_updates"]["colour"] == "blue"
    assert "Ignored conflicting" in rows[0]["guard_events"][0]


@pytest.mark.parametrize(
    "status,body,category",
    [
        (429, {}, "rate_limit_or_quota"),
        (
            200,
            {"choices": [{"finish_reason": "length", "message": {"content": "{"}}]},
            "truncated_output",
        ),
        (
            200,
            {"choices": [{"finish_reason": "stop", "message": {"content": "not json"}}]},
            "invalid_json",
        ),
        (
            200,
            {
                "choices": [
                    {"finish_reason": "stop", "message": {"content": '{"next_action":"send"}'}}
                ]
            },
            "brain_schema_rejection",
        ),
    ],
)
def test_safe_failures_no_retry(status, body, category):
    rows, calls = evaluate_response(httpx.Response(status, json=body), run.CASES[:2])
    assert rows[0]["category"] == category
    assert len(calls) == (1 if status == 429 else 2)
    assert "output" not in rows[0]


def test_scoring_catches_bad_model_not_just_valid_schema():
    response = httpx.Response(
        200,
        json={
            "choices": [
                {
                    "finish_reason": "stop",
                    "message": {"content": '{"intent":"unknown","next_action":"none"}'},
                }
            ]
        },
    )
    rows, _ = evaluate_response(response, run.CASES[:1])
    assert rows[0]["schema_valid"] and rows[0]["layer"] == "model_scoring"


def test_cancelled_provider_stops_run():
    class Cancelled:
        async def plan_brain_with_usage(self, context):
            raise asyncio.CancelledError()

    rows = asyncio.run(run.evaluate(Cancelled()))
    assert len(rows) == 1 and rows[0]["layer"] == "cancelled_or_timeout"


def test_navigation_uses_existing_provider_and_validator():
    body = {
        "status": "ready",
        "steps": [
            {"kind": "navigate", "url": "https://www.amazon.in/"},
            {"kind": "search", "site": "amazon", "query": "desk organisers"},
            {"kind": "scroll_down"},
        ],
    }
    response = httpx.Response(
        200, json={"choices": [{"finish_reason": "stop", "message": {"content": json.dumps(body)}}]}
    )
    rows, calls = evaluate_response(response, [run.CASES[-1]])
    assert len(calls) == 1 and rows[0]["layer"] == "passed"


def test_usage_includes_truncated_responses_without_inventing_missing_usage():
    from summarize import measurements

    report = {
        "case_count": 12,
        "rows": [
            {"layer": "passed", "schema_valid": True},
            {"layer": "provider_or_schema", "schema_valid": False, "category": "truncated_output"},
        ],
        "http_metadata": [
            {"http_status": 200, "usage": {"total_tokens": 100}},
            {"http_status": 200, "usage": {"total_tokens": 70}},
        ],
        "summary": {},
    }
    result = measurements(report)
    assert result["total_tokens_reported"] == 170
    assert result["unattempted_cases"] == 10
    assert result["live_broad_reasoning_score"] is None
