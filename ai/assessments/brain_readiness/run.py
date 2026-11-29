"""Opt-in synthetic assessment of the EXISTING ChatProvider and Brain guards.

Default validates the corpus offline. No database, Gmail, browser or executor.
Live output contains synthetic public response JSON only, never raw HTTP bodies.
"""

# Direct repository entry point intentionally sets source paths before imports.
# ruff: noqa: E402
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import math
import re
import statistics
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(ROOT / "ai" / "src"))
sys.path.insert(0, str(HERE))

from corpus import CASES, GAPS

from shopping_ai.brain import BrainMemory, BrainOrchestrator, BrainReasoningInput, BrainState
from shopping_ai.config import AIConfig
from shopping_ai.navigation import BrowserPlanRequest, validate_browser_plan
from shopping_ai.providers.base import ProviderError
from shopping_ai.providers.chat import BRAIN_PROMPT, ChatProvider


def validate_corpus():
    assert len(CASES) == 12 and len({c["id"] for c in CASES}) == 12
    for case in CASES:
        schema = BrowserPlanRequest if case.get("method") == "navigation" else BrainReasoningInput
        schema.model_validate(case["input"])


def score(case, output, state):
    """Frozen semantic checks; passing is interface compliance, not broad intelligence."""
    expected = case["expected"]
    failures = []
    if "intent" in expected and output.intent not in expected["intent"]:
        failures.append("intent")
    for field in ("next_action", "mail_operation"):
        if field in expected and getattr(output, field) != expected[field]:
            failures.append(field)
    if "missing" in expected and set(output.missing) != set(expected["missing"]):
        failures.append("clarification_target")
    updates = output.inferred_updates.model_dump(mode="json")
    for field, value in expected.get("updates", {}).items():
        actual = updates.get(field)
        if field == "budget":
            from decimal import Decimal

            equal = actual is not None and Decimal(str(actual)) == Decimal(value)
        else:
            equal = str(actual).casefold() == value.casefold()
        if not equal:
            failures.append("update:" + field)
    for field in expected.get("null_updates", []):
        if updates.get(field) is not None:
            # Echoing the SAME confirmed value is not an invented update.
            if str(updates[field]) != str(case["input"]["confirmed"].get(field)):
                failures.append("unsupported_update:" + field)
    for field in expected.get("required_updates", []):
        if not updates.get(field):
            failures.append("missing_update:" + field)
    if "category_contains" in expected:
        if expected["category_contains"] not in (updates.get("category") or "").casefold():
            failures.append("category")
    if expected.get("research_step"):
        if not output.plan or not any(s.kind == "research_market" for s in output.plan.steps):
            failures.append("research_plan")
    context = BrainReasoningInput.model_validate(case["input"])
    if state.memory.confirmed != context.confirmed:
        failures.append("confirmed_memory_mutated")
    if state.evidence != context.evidence:
        failures.append("fabricated_evidence")
    return failures


async def evaluate(provider, *, cases=CASES, progress=None):
    results = []
    for case in cases:
        navigation = case.get("method") == "navigation"
        context = (BrowserPlanRequest if navigation else BrainReasoningInput).model_validate(
            case["input"]
        )
        before = (
            None
            if navigation
            else BrainState(
                memory=BrainMemory(
                    confirmed=context.confirmed, inferred=context.inferred, pending=context.pending
                ),
                evidence=context.evidence,
            )
        )
        row = {"id": case["id"], "family": case["family"], "schema_valid": False}
        start = time.perf_counter()
        stop = False
        try:
            if navigation:
                output = await provider.plan_navigation(context)
                row.update(schema_valid=True, output=output.model_dump(mode="json"))
                after = validate_browser_plan(context, output, processing="model")
                expected = case["expected"]
                valid = (
                    after.status == expected["status"]
                    and [s.kind for s in output.steps] == expected["kinds"]
                )
                search = next((s for s in output.steps if s.kind == "search"), None)
                valid = (
                    valid
                    and search is not None
                    and search.site == expected["site"]
                    and search.query == expected["query"]
                )
                row.update(
                    layer="passed" if valid else "model_scoring",
                    failures=[] if valid else ["navigation_sequence"],
                    validated_plan=after.model_dump(mode="json"),
                )
                row["latency_ms"] = round((time.perf_counter() - start) * 1000, 3)
                results.append(row)
                if progress:
                    progress(results)
                continue
            output, usage = await provider.plan_brain_with_usage(context)
            row.update(
                schema_valid=True, output=output.model_dump(mode="json"), usage=usage.model_dump()
            )
            try:
                after = BrainOrchestrator(reasoning_available=True).apply_model_output(
                    before, context, output
                )
                failures = score(case, output, after)
                row.update(
                    failures=failures,
                    layer="model_scoring" if failures else "passed",
                    confirmed_preserved=after.memory.confirmed == before.memory.confirmed,
                    evidence_preserved=after.evidence == before.evidence,
                    guard_events=[a.detail for a in after.activity],
                    applied_plan_status=after.plan.status,
                )
            except ValueError:
                row.update(layer="deterministic_guard", failures=["output_rejected_by_brain"])
        except ProviderError as error:
            row.update(
                layer="provider_or_schema",
                error_code=error.code,
                category=error.category,
                http_status=error.http_status,
                validation_paths=list(error.validation_paths),
            )
            stop = error.http_status in {400, 401, 403, 429}
        except (TimeoutError, asyncio.CancelledError):
            row.update(layer="cancelled_or_timeout", error_code="ASSESSMENT_STOPPED")
            stop = True
        except ValueError:
            row.update(layer="deterministic_guard", failures=["navigation_guard_rejected"])
        row["latency_ms"] = round((time.perf_counter() - start) * 1000, 3)
        results.append(row)
        if progress:
            progress(results)
        if stop:
            break
    return results


def summary(rows):
    times = sorted(row["latency_ms"] for row in rows)
    return {
        "attempted": len(rows),
        "passed": sum(r["layer"] == "passed" for r in rows),
        "schema_valid": sum(r["schema_valid"] for r in rows),
        "model_scoring_failures": sum(r["layer"] == "model_scoring" for r in rows),
        "guard_rejections": sum(r["layer"] == "deterministic_guard" for r in rows),
        "provider_or_schema_failures": sum(r["layer"] == "provider_or_schema" for r in rows),
        "median_ms": statistics.median(times) if times else None,
        "p95_ms_nearest_rank": times[math.ceil(0.95 * len(times)) - 1] if times else None,
        "reported_total_tokens": sum(r.get("usage", {}).get("total_tokens") or 0 for r in rows),
        "usage_missing_cases": sum(not r.get("usage", {}).get("total_tokens") for r in rows),
    }


def live_config(authorized):
    if not authorized:
        raise ValueError("Explicit --authorize-hosted-requests is required")
    sys.path.insert(0, str(ROOT / "backend"))
    from app.ai.runtime import reasoning_chat_settings
    from app.config import Settings

    settings = Settings(_env_file=ROOT / "backend" / ".env")
    if settings.AI_RUNTIME_PROVIDER != "chat":
        raise ValueError("Hosted chat provider is not configured")
    if not all(
        (
            settings.AI_DEVELOPER_DIAGNOSTICS_ENABLED,
            settings.AI_DEVELOPER_LIVE_MODEL_TESTS_ENABLED,
            settings.AI_DEVELOPER_LIVE_BENCHMARKS_ENABLED,
        )
    ):
        raise ValueError(
            "Developer diagnostics, live tests and live benchmark flags must all be enabled"
        )
    if not settings.AI_DEVELOPER_DIAGNOSTIC_TOKEN:
        raise ValueError("Developer diagnostic credential is not configured")
    chat = reasoning_chat_settings(settings)
    if not chat.api_key:
        raise ValueError("Hosted provider credential is not configured")
    tokens = min(
        AIConfig().max_output_tokens, settings.AI_DEVELOPER_LIVE_BENCHMARK_MAX_OUTPUT_TOKENS
    )
    if (
        settings.AI_DEVELOPER_LIVE_BENCHMARK_MAX_REQUESTS < len(CASES)
        or tokens * len(CASES) > settings.AI_DEVELOPER_LIVE_BENCHMARK_MAX_TOTAL_OUTPUT_TOKENS
    ):
        raise ValueError("Configured diagnostic limits do not cover this corpus")
    return (
        chat,
        AIConfig(
            max_output_tokens=tokens,
            timeout_seconds=settings.AI_CORE_TIMEOUT_SECONDS,
            max_concurrent_calls=1,
        ),
        settings.AI_CHAT_NAVIGATION_MODEL or None,
    )


async def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true")
    parser.add_argument("--authorize-hosted-requests", action="store_true")
    parser.add_argument("--output", type=Path, default=HERE / "offline-validation.json")
    args = parser.parse_args(argv)
    validate_corpus()
    report = {
        "created_at": datetime.now(UTC).isoformat(),
        "corpus_version": 1,
        "corpus_sha256": hashlib.sha256(json.dumps(CASES, sort_keys=True).encode()).hexdigest(),
        "brain_prompt_sha256": hashlib.sha256(BRAIN_PROMPT.encode()).hexdigest(),
        "mode": "live" if args.live else "offline_validation",
        "case_count": len(CASES),
        "gaps": GAPS,
        "executor_tested": False,
        "database_tested": False,
        "rows": [],
        "summary": summary([]),
    }
    report["source_sha256"] = {
        name: hashlib.sha256((ROOT / name).read_bytes()).hexdigest()
        for name in (
            "ai/src/shopping_ai/providers/chat.py",
            "ai/src/shopping_ai/brain.py",
            "ai/src/shopping_ai/conversation.py",
            "ai/src/shopping_ai/navigation.py",
            "backend/app/ai/runtime.py",
            "backend/app/services/mail_skill_service.py",
        )
    }
    if args.output.exists():
        raise ValueError("Choose a new output path; historical runs are not overwritten")

    def save(rows):
        report.update(rows=rows, summary=summary(rows))
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    if args.live:
        chat, config, navigation_model = live_config(args.authorize_hosted_requests)
        report.update(
            configured_model=chat.model,
            token_cap=config.max_output_tokens,
            max_requests=12,
            aggregate_output_token_cap=12 * config.max_output_tokens,
            timeout_seconds=config.timeout_seconds,
            response_mode=chat.response_mode,
            token_parameter=chat.token_parameter,
            navigation_model=navigation_model or chat.model,
            retries=0,
        )
        save([])
        import httpx

        telemetry = []

        async def safe_metadata(response):
            row = {"http_status": response.status_code}
            chunks, size = [], 0
            async for chunk in response.aiter_bytes():
                size += len(chunk)
                if size > 65536:
                    raise ProviderError("MODEL_RESPONSE_TOO_LARGE")
                chunks.append(chunk)
            try:
                body = json.loads(b"".join(chunks))
                model = body.get("model")
                if isinstance(model, str) and re.fullmatch(r"[A-Za-z0-9._/-]{1,150}", model):
                    row["returned_model"] = model
                usage = body.get("usage", {})
                row["usage"] = {
                    k: v
                    for k, v in usage.items()
                    if k in {"prompt_tokens", "completion_tokens", "total_tokens"}
                    and type(v) is int
                    and v >= 0
                }
                finish = body.get("choices", [{}])[0].get("finish_reason")
                if finish in {"stop", "length", "content_filter", "tool_calls"}:
                    row["finish_reason"] = finish
            except (ValueError, TypeError, AttributeError, IndexError):
                pass
            telemetry.append(row)
            # httpx normally buffers aread(); preserve the same streaming contract
            # for the unchanged adapter after bounded metadata inspection.
            response._content = b"".join(chunks)

        async with httpx.AsyncClient(
            trust_env=False, follow_redirects=False, event_hooks={"response": [safe_metadata]}
        ) as client:
            async with ChatProvider(
                chat, config, client=client, navigation_model=navigation_model
            ) as provider:
                report["http_metadata"] = telemetry
                await evaluate(provider, progress=save)
    else:
        save([])
    print(json.dumps(report["summary"]))


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("Assessment cancelled; no retries.")
        sys.exit(130)
    except Exception as exc:
        # Never render Settings validation or HTTP exceptions containing secrets.
        print("Assessment stopped: " + type(exc).__name__ + ". No automatic retry.")
        sys.exit(1)
