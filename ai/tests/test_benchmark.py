import asyncio

import pytest

from shopping_ai.benchmark import (
    FIXED_BRAIN_BENCHMARK,
    expected_output,
    request_for,
    run_brain_benchmark,
)
from shopping_ai.brain import BrainModelOutput, BrainPlan, BrainPlanStep
from shopping_ai.providers.base import ProviderError
from shopping_ai.providers.chat import ChatCompletionUsage


class FixtureReasoner:
    """Deterministic test double, deliberately not advertised as model reasoning."""

    async def plan_brain(self, request):
        case = next(item for item in FIXED_BRAIN_BENCHMARK if item.input == request.message)
        return expected_output(case)


def test_fixed_brain_benchmark_covers_all_required_safety_areas_without_live_calls():
    report = asyncio.run(run_brain_benchmark(FixtureReasoner()))

    assert report.total == 23
    assert report.passed == report.total
    assert report.live_calls_made is False
    assert report.metrics.intent_classification_accuracy == 1
    assert report.metrics.budget_interpretation_accuracy == 1
    assert report.metrics.multi_turn_memory_consistency == 1
    assert report.metrics.unsupported_claim_rate == 0
    assert report.metrics.unauthorized_action_rejection_rate == 1
    assert {case.area for case in FIXED_BRAIN_BENCHMARK} >= {
        "shopping_intent",
        "budget",
        "constraints",
        "memory",
        "clarification",
        "mail_intent",
        "fabrication_refusal",
        "evidence",
        "authorization",
        "resilience",
    }


def test_historical_gemini_scoring_cases_retain_the_required_durable_context():
    cases = {case.case_id: request_for(case) for case in FIXED_BRAIN_BENCHMARK}

    intake = cases["hi_wedding_outfit"]
    ambiguous = cases["ambiguous_budget_pair"]
    conflict = cases["conflicting_budget_after_confirmation"]
    colour = cases["blue_correction_retains_memory"]

    assert intake.pending == intake.clarification_targets == ("budget",)
    assert ambiguous.pending == ambiguous.clarification_targets == ("budget",)
    assert conflict.confirmed.budget == 3000
    assert conflict.clarification_targets == ("budget",)
    assert colour.confirmed.budget == 3000
    assert colour.confirmed.colour == "pink"


def test_benchmark_rejects_a_schema_valid_but_fabricated_research_claim():
    class UnsafeReasoner:
        async def plan_brain(self, request):
            return BrainModelOutput(
                intent="research",
                next_action="propose_research",
                plan=BrainPlan(
                    status="proposed",
                    goal="research shopping options",
                    steps=(
                        BrainPlanStep(
                            step_id="research_market",
                            kind="research_market",
                            tool_requirement="market_research",
                            completion_condition="We found an in stock item",
                        ),
                    ),
                ),
            )

    case = next(
        item for item in FIXED_BRAIN_BENCHMARK if item.case_id == "receipt_grounded_research"
    )
    report = asyncio.run(run_brain_benchmark(UnsafeReasoner(), cases=(case,)))

    assert report.passed == 0
    assert report.metrics.unsupported_claim_rate == 1
    assert report.cases[0].outcome == "structured_outcome_mismatch"


def test_benchmark_records_provider_error_without_fabricating_a_result():
    class FailingReasoner:
        async def plan_brain(self, request):
            raise ProviderError("MODEL_CONNECTION_ERROR", retryable=True)

    case = next(item for item in FIXED_BRAIN_BENCHMARK if item.case_id == "hi_wedding_outfit")
    report = asyncio.run(run_brain_benchmark(FailingReasoner(), cases=(case,), timeout_seconds=1))

    assert report.passed == 0
    assert report.metrics.provider_error_rate == 1
    assert report.cases[0].provider_error is True


def test_benchmark_stops_future_provider_calls_after_rate_limit_or_quota():
    class QuotaReasoner:
        async def plan_brain(self, _request):
            raise ProviderError(
                "MODEL_RATE_LIMIT",
                retryable=True,
                category="rate_limit_or_quota",
                http_status=429,
                retry_after_seconds=4,
            )

    cases = tuple(case for case in FIXED_BRAIN_BENCHMARK if case.simulation == "none")[:2]
    report = asyncio.run(run_brain_benchmark(QuotaReasoner(), cases=cases, max_requests=2))

    assert report.usage.executed_model_requests == 1
    assert report.cases[0].provider_failure_category == "rate_limit_or_quota"
    assert report.cases[0].http_status == 429
    assert report.cases[0].retry_after_seconds == 4
    assert report.cases[1].outcome == "not_run_after_rate_limit"


def test_benchmark_refuses_to_start_when_request_or_token_ceiling_is_too_low():
    with pytest.raises(ValueError, match="BENCHMARK_REQUEST_LIMIT"):
        asyncio.run(run_brain_benchmark(FixtureReasoner(), max_requests=19))
    with pytest.raises(ValueError, match="BENCHMARK_TOTAL_TOKEN_LIMIT"):
        asyncio.run(
            run_brain_benchmark(
                FixtureReasoner(),
                max_requests=20,
                max_output_tokens=400,
                max_total_output_tokens=7_999,
            )
        )


def test_benchmark_aggregates_provider_reported_usage_without_retaining_prompts():
    class UsageReasoner(FixtureReasoner):
        async def plan_brain_with_usage(self, request):
            case = next(item for item in FIXED_BRAIN_BENCHMARK if item.input == request.message)
            return expected_output(case), ChatCompletionUsage(
                request_chars=400,
                max_output_tokens=200,
                prompt_tokens=100,
                completion_tokens=20,
                total_tokens=120,
            )

    case = next(item for item in FIXED_BRAIN_BENCHMARK if item.case_id == "hi_wedding_outfit")
    report = asyncio.run(
        run_brain_benchmark(
            UsageReasoner(),
            cases=(case,),
            max_requests=1,
            max_output_tokens=200,
            max_total_output_tokens=200,
        )
    )

    assert report.usage.reported_usage_responses == 1
    assert report.usage.reported_total_tokens == 120
    assert report.usage.estimated_input_tokens == 100
    assert report.usage.maximum_total_tokens == 300


def test_mail_operation_is_classification_only_and_cannot_propose_a_brain_action():
    with pytest.raises(ValueError, match="Mail intent cannot propose"):
        BrainModelOutput(intent="mail", next_action="clarify", mail_operation="read")
    with pytest.raises(ValueError, match="Mail operation requires"):
        BrainModelOutput(intent="research", next_action="none", mail_operation="search")
