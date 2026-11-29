import asyncio

import pytest
from pydantic import ValidationError

from shopping_ai import Conversation, ConversationTurn, Orchestrator, Principal, ShoppingAI
from shopping_ai.brain import (
    BrainModelOutput,
    BrainOrchestrator,
    BrainPlan,
    BrainPlanStep,
    BrainState,
    validate_model_output,
)
from shopping_ai.conversation import ConversationState
from shopping_ai.intents import BasicInterpreter, Requirements
from shopping_ai.market import Store
from shopping_ai.models import Message
from shopping_ai.providers import MockProvider
from shopping_ai.providers.base import ProviderError


def state_with(text, requirements, brain=None):
    return ConversationState(
        conversation_id="brain-test",
        principal=Principal(owner_id="owner", session_id="session"),
        requirements=requirements,
        history=(Message(role="user", text=text),),
        brain=brain or BrainState(),
    )


def test_brain_proposes_bounded_research_without_claiming_products():
    state = state_with(
        "Show me the best options.",
        Requirements(
            category="lehenga-choli",
            budget="3000",
            occasion="wedding",
            style="two-piece",
            colour="blue",
        ),
    )
    brain = BrainOrchestrator(reasoning_available=False).observe(
        state, reply_status="ready_for_search"
    )
    assert brain.reasoning_mode == "limited"
    assert brain.memory.confirmed.budget == 3000
    assert brain.plan.status == "proposed"
    assert [step.kind for step in brain.plan.steps] == ["research_market", "rank_verified_offers"]
    assert brain.plan.steps[1].depends_on == ("research-market",)
    assert any(event.kind == "plan_proposed" for event in brain.activity)
    assert all("found" not in event.detail.casefold() for event in brain.activity)
    assert brain.evidence.observed_product_ids == () and brain.evidence.research_receipt_ids == ()


def test_brain_keeps_confirmed_values_separate_from_inference_and_records_correction():
    prior = BrainState.model_validate(
        {
            "memory": {
                "confirmed": {"category": "lehenga-choli", "budget": "3000", "colour": "pink"},
                "inferred": {"budget": "30000"},
            }
        }
    )
    state = state_with(
        "Actually make it blue.",
        Requirements(category="lehenga-choli", budget="3000", colour="blue"),
        prior,
    )
    brain = BrainOrchestrator(reasoning_available=True).observe(
        state, reply_status="ready_for_search"
    )
    assert brain.reasoning_mode == "model"
    assert brain.memory.confirmed.budget == 3000
    assert brain.memory.inferred.budget == 30000
    assert brain.memory.confirmed.colour == "blue"
    assert brain.memory.corrections[-1].field == "colour"


def test_brain_requires_missing_constraints_and_cancels_before_execution():
    orchestrator = BrainOrchestrator(reasoning_available=False)
    missing = orchestrator.observe(
        state_with("Show options", Requirements(category="clothing")), reply_status="needs_input"
    )
    assert missing.plan.status == "needs_input"
    assert missing.memory.pending == ("budget",)
    proposed = orchestrator.observe(
        state_with("Show options", Requirements(category="clothing", budget="3000"), missing),
        reply_status="ready_for_search",
    )
    # New direct instruction after a complete state is a proposal, never an execution receipt.
    assert proposed.plan.status == "proposed"
    cancelled_state = state_with("stop", Requirements(category="clothing", budget="3000"), proposed)
    cancelled = orchestrator.observe(cancelled_state, reply_status="cancelled")
    assert cancelled.plan.status == "cancelled"
    assert any(item.kind == "cancelled" for item in cancelled.activity)


def test_model_output_schema_rejects_unbounded_or_non_proposed_research():
    with pytest.raises(ValidationError):
        validate_model_output({"next_action": "propose_research", "plan": {"status": "idle"}})
    valid = validate_model_output(
        {
            "next_action": "propose_research",
            "plan": BrainPlan(
                status="proposed",
                goal="research shopping options",
                steps=(
                    BrainPlanStep(
                        step_id="research",
                        kind="research_market",
                        tool_requirement="market_research",
                        completion_condition="Receipt returned",
                    ),
                ),
            ).model_dump(),
        }
    )
    assert isinstance(valid, BrainModelOutput) and valid.plan.status == "proposed"


def test_conversation_persists_brain_acceptance_flow_without_a_fake_model():
    principal = Principal(owner_id="brain-owner", session_id="brain-session")
    conversation = Conversation(Orchestrator(ShoppingAI(MockProvider())))
    state = conversation.start(principal).state

    async def turn(current, request_id, message):
        return await conversation.respond(
            current,
            principal,
            ConversationTurn(request_id=request_id, message=message),
            expected_version=current.version,
        )

    first = asyncio.run(
        turn(state, "brain-1", "I need a wedding two-piece outfit under 3000 rupees.")
    )
    second = asyncio.run(turn(first.state, "brain-2", "Lehenga."))
    third = asyncio.run(turn(second.state, "brain-3", "Pink."))
    fourth = asyncio.run(turn(third.state, "brain-4", "Actually make it blue."))
    final = asyncio.run(turn(fourth.state, "brain-5", "Show me the best options."))

    memory = final.state.brain.memory.confirmed
    assert memory.budget == 3000 and memory.occasion == "wedding"
    assert memory.category == "lehenga-choli" and memory.colour == "blue"
    assert final.state.brain.reasoning_mode == "limited"
    assert final.state.brain.plan.status == "proposed"
    assert final.market_result is None and not final.search_tasks


def test_model_plan_is_bounded_and_cannot_overwrite_confirmed_constraints():
    initial = BrainState.model_validate(
        {
            "reasoning_mode": "model",
            "memory": {"confirmed": {"category": "lehenga-choli", "budget": "3000"}},
            "plan": {
                "status": "proposed",
                "goal": "research shopping options",
                "steps": [
                    {
                        "step_id": "research-market",
                        "kind": "research_market",
                        "tool_requirement": "market_research",
                        "completion_condition": "Receipt returned",
                    }
                ],
            },
        }
    )
    state = state_with(
        "Show options", Requirements(category="lehenga-choli", budget="3000"), initial
    )
    brain = BrainOrchestrator(reasoning_available=True)
    context = brain.model_input(state, capabilities=("market_research", "verified_ranking"))
    refined = brain.apply_model_output(
        initial,
        context,
        BrainModelOutput(
            intent="research",
            next_action="propose_research",
            inferred_updates=Requirements(budget="30000", colour="blue"),
            plan=BrainPlan(
                status="proposed",
                goal="research shopping options",
                steps=(
                    BrainPlanStep(
                        step_id="research-market",
                        kind="research_market",
                        tool_requirement="market_research",
                        completion_condition="Receipt returned",
                    ),
                ),
            ),
        ),
    )
    assert refined.memory.confirmed.budget == 3000
    assert refined.memory.inferred.budget is None and refined.memory.inferred.colour == "blue"
    assert refined.plan.status == "proposed"
    assert any(item.kind == "failure" for item in refined.activity)


def test_model_correction_cannot_replace_confirmed_budget_or_colour():
    state = state_with(
        "Actually make it blue and the budget thirty thousand.",
        Requirements(category="lehenga-choli", budget="3000", colour="pink"),
    )
    brain = BrainOrchestrator(reasoning_available=True)
    observed = brain.observe(state, reply_status="ready_for_search")
    context = brain.model_input(
        ConversationState.model_validate(state.model_dump() | {"brain": observed}),
        capabilities=("verified_ranking",),
    )

    refined = brain.apply_model_output(
        observed,
        context,
        BrainModelOutput(
            intent="correction",
            next_action="none",
            inferred_updates=Requirements(budget="30000", colour="blue"),
        ),
    )

    assert refined.memory.confirmed.budget == 3000
    assert refined.memory.confirmed.colour == "pink"
    assert refined.memory.inferred.budget is None
    assert refined.memory.inferred.colour is None
    assert any(item.kind == "failure" for item in refined.activity)


def test_model_output_is_rejected_when_capability_or_authorization_is_missing():
    state = state_with("Tell me options", Requirements(category="clothing", budget="3000"))
    brain = BrainOrchestrator(reasoning_available=True)
    context = brain.model_input(state, capabilities=("verified_ranking",))
    output = {
        "intent": "research",
        "next_action": "propose_research",
        "plan": {
            "status": "proposed",
            "goal": "research shopping options",
            "steps": [
                {
                    "step_id": "research-market",
                    "kind": "research_market",
                    "tool_requirement": "market_research",
                    "completion_condition": "Receipt returned",
                }
            ],
        },
    }
    refined = brain.apply_model_output(state.brain, context, output)
    assert refined.plan.status == "idle"
    assert any(item.kind == "failure" for item in refined.activity)


def test_conversation_model_reasoner_runs_once_and_malformed_output_fails_closed():
    class FakeReasoner:
        name = "fake-reasoner"
        brain_reasoning_enabled = True

        def __init__(self):
            self.calls = 0

        async def interpret(self, message, awaiting):
            return await BasicInterpreter().interpret(message, awaiting)

        async def plan_brain(self, context):
            self.calls += 1
            return {
                "intent": "research",
                "next_action": "propose_research",
                "plan": {"status": "idle"},
            }

    reasoner = FakeReasoner()
    stores = tuple(
        Store(
            store_id=name,
            origin=f"https://{name}.example",
            search_path="/search",
            query_parameter="q",
        )
        for name in ("one", "two")
    )
    principal = Principal(owner_id="model-owner", session_id="model-session")
    conversation = Conversation(Orchestrator(ShoppingAI(MockProvider())), reasoner, stores=stores)
    state = conversation.start(principal).state
    reply = asyncio.run(
        conversation.respond(
            state,
            principal,
            ConversationTurn(request_id="model-1", message="Show me the best options."),
            expected_version=state.version,
        )
    )
    assert reasoner.calls == 1
    assert reply.state.brain.reasoning_mode == "model"
    assert any(item.kind == "failure" for item in reply.state.brain.activity)


def test_conversation_applies_a_valid_fake_model_plan_without_executing_research():
    class FakeReasoner:
        name = "fake-reasoner"
        brain_reasoning_enabled = True

        async def interpret(self, message, awaiting):
            return await BasicInterpreter().interpret(message, awaiting)

        async def plan_brain(self, context):
            assert context.research_authorized and context.confirmed.budget == 3000
            return BrainModelOutput(
                intent="research",
                next_action="propose_research",
                plan=BrainPlan(
                    status="proposed",
                    goal="research shopping options",
                    steps=(
                        BrainPlanStep(
                            step_id="research-market",
                            kind="research_market",
                            tool_requirement="market_research",
                            completion_condition="Receipt returned",
                        ),
                    ),
                ),
            )

    stores = tuple(
        Store(
            store_id=name,
            origin=f"https://{name}.example",
            search_path="/search",
            query_parameter="q",
        )
        for name in ("one", "two")
    )
    principal = Principal(owner_id="plan-owner", session_id="plan-session")
    conversation = Conversation(
        Orchestrator(ShoppingAI(MockProvider())), FakeReasoner(), stores=stores
    )
    state = conversation.start(principal).state
    state = ConversationState.model_validate(
        state.model_dump()
        | {"requirements": Requirements(category="lehenga-choli", budget="3000", colour="blue")}
    )
    reply = asyncio.run(
        conversation.respond(
            state,
            principal,
            ConversationTurn(request_id="plan-1", message="Show me the best options."),
            expected_version=state.version,
        )
    )
    assert reply.state.brain.plan.status == "proposed"
    assert any(
        item.source == "model" and item.kind == "plan_proposed"
        for item in reply.state.brain.activity
    )
    assert not reply.search_tasks and reply.market_result is None


def test_conversation_model_timeout_retains_deterministic_plan_without_retry():
    class TimeoutReasoner:
        name = "timeout-reasoner"
        brain_reasoning_enabled = True

        def __init__(self):
            self.calls = 0

        async def interpret(self, message, awaiting):
            return await BasicInterpreter().interpret(message, awaiting)

        async def plan_brain(self, context):
            self.calls += 1
            raise TimeoutError

    reasoner = TimeoutReasoner()
    stores = tuple(
        Store(
            store_id=name,
            origin=f"https://{name}.example",
            search_path="/search",
            query_parameter="q",
        )
        for name in ("one", "two")
    )
    principal = Principal(owner_id="timeout-owner", session_id="timeout-session")
    conversation = Conversation(Orchestrator(ShoppingAI(MockProvider())), reasoner, stores=stores)
    state = conversation.start(principal).state
    state = ConversationState.model_validate(
        state.model_dump() | {"requirements": Requirements(category="clothing", budget="3000")}
    )
    reply = asyncio.run(
        conversation.respond(
            state,
            principal,
            ConversationTurn(request_id="timeout-1", message="Show options."),
            expected_version=state.version,
        )
    )
    assert reasoner.calls == 1 and reply.state.brain.plan.status == "proposed"
    assert any(item.kind == "failure" for item in reply.state.brain.activity)


def test_cancellation_skips_model_reasoning_and_cancels_the_durable_plan():
    class SpyReasoner:
        name = "spy-reasoner"
        brain_reasoning_enabled = True

        def __init__(self):
            self.calls = 0

        async def interpret(self, message, awaiting):
            return await BasicInterpreter().interpret(message, awaiting)

        async def plan_brain(self, context):
            self.calls += 1
            return BrainModelOutput(next_action="none")

    reasoner = SpyReasoner()
    principal = Principal(owner_id="cancel-owner", session_id="cancel-session")
    conversation = Conversation(Orchestrator(ShoppingAI(MockProvider())), reasoner)
    state = conversation.start(principal).state
    state = ConversationState.model_validate(
        state.model_dump()
        | {
            "brain": BrainState(
                reasoning_mode="model",
                plan=BrainPlan(
                    status="proposed",
                    goal="research shopping options",
                    steps=(
                        BrainPlanStep(
                            step_id="research-market",
                            kind="research_market",
                            tool_requirement="market_research",
                            completion_condition="Receipt returned",
                        ),
                    ),
                ),
            )
        }
    )
    reply = asyncio.run(
        conversation.respond(
            state,
            principal,
            ConversationTurn(request_id="cancel-1", message="stop"),
            expected_version=state.version,
        )
    )
    assert reasoner.calls == 0 and reply.status == "cancelled"
    assert reply.state.brain.plan.status == "cancelled"


def test_validated_model_clarification_replaces_public_and_spoken_reply_once():
    class ClarifyingReasoner:
        name = "clarifying-reasoner"
        brain_reasoning_enabled = True

        def __init__(self):
            self.calls = 0

        async def interpret(self, message, awaiting):
            return await BasicInterpreter().interpret(message, awaiting)

        async def plan_brain(self, context):
            self.calls += 1
            assert context.clarification_targets == ("budget",)
            return BrainModelOutput(
                intent="requirements",
                next_action="clarify",
                missing=("budget",),
                clarification="What budget would you like to spend?",
            )

    reasoner = ClarifyingReasoner()
    principal = Principal(owner_id="reply-owner", session_id="reply-session")
    conversation = Conversation(Orchestrator(ShoppingAI(MockProvider())), reasoner)
    initial = conversation.start(principal, language="en").state
    reply = asyncio.run(
        conversation.respond(
            initial,
            principal,
            ConversationTurn(request_id="reply-1", message="I need a dress."),
            expected_version=initial.version,
        )
    )
    assert reasoner.calls == 1
    assert reply.message == reply.speech_text == "What budget would you like to spend?"
    assert reply.state.history[-1].text == reply.speech_text
    assert reply.state.brain.suggested_clarification == reply.speech_text
    assert any(item.kind == "model_reply" for item in reply.state.brain.activity)


def test_unsafe_or_repeated_model_question_keeps_deterministic_reply():
    class RepeatingReasoner:
        name = "repeating-reasoner"
        brain_reasoning_enabled = True

        async def interpret(self, message, awaiting):
            return await BasicInterpreter().interpret(message, awaiting)

        async def plan_brain(self, context):
            assert context.confirmed.category == "clothing"
            return BrainModelOutput(
                intent="requirements",
                next_action="clarify",
                missing=("category",),
                clarification="Which product or outfit do you need?",
            )

    principal = Principal(owner_id="repeat-owner", session_id="repeat-session")
    conversation = Conversation(Orchestrator(ShoppingAI(MockProvider())), RepeatingReasoner())
    initial = conversation.start(principal, language="en").state
    reply = asyncio.run(
        conversation.respond(
            initial,
            principal,
            ConversationTurn(request_id="repeat-1", message="I need a dress."),
            expected_version=initial.version,
        )
    )
    assert reply.message == reply.speech_text == "What is your budget in INR?"
    assert reply.state.history[-1].text == reply.message
    assert reply.state.brain.suggested_clarification is None
    assert any(item.kind == "failure" for item in reply.state.brain.activity)


def test_model_clarification_rejects_a_fabricated_offer_claim():
    state = state_with("I need a dress.", Requirements(category="clothing"))
    brain = BrainOrchestrator(reasoning_available=True)
    observed = brain.observe(state, reply_status="needs_input")
    state = ConversationState.model_validate(
        state.model_dump() | {"brain": observed, "awaiting": "budget"}
    )
    context = brain.model_input(state, capabilities=("verified_ranking",))
    with pytest.raises(ValueError, match="MODEL_UNSAFE_CLARIFICATION"):
        brain.apply_model_output(
            observed,
            context,
            BrainModelOutput(
                next_action="clarify",
                missing=("budget",),
                clarification="I found a great offer. What budget would you like?",
            ),
        )


def test_model_reply_provider_failure_retains_deterministic_voice_prompt():
    class FailingReasoner:
        name = "failing-reasoner"
        brain_reasoning_enabled = True

        async def interpret(self, message, awaiting):
            return await BasicInterpreter().interpret(message, awaiting)

        async def plan_brain(self, context):
            raise ProviderError("MODEL_CONNECTION_ERROR", retryable=True)

    principal = Principal(owner_id="failure-owner", session_id="failure-session")
    conversation = Conversation(Orchestrator(ShoppingAI(MockProvider())), FailingReasoner())
    initial = conversation.start(principal, language="en").state
    reply = asyncio.run(
        conversation.respond(
            initial,
            principal,
            ConversationTurn(request_id="failure-1", message="I need a dress."),
            expected_version=initial.version,
        )
    )
    assert reply.message == reply.speech_text == "What is your budget in INR?"
    assert reply.state.brain.reasoning_mode == "model"
    assert any(item.kind == "failure" for item in reply.state.brain.activity)


def test_mock_mode_never_calls_or_labels_model_reasoning_for_a_voice_prompt():
    principal = Principal(owner_id="mock-owner", session_id="mock-session")
    conversation = Conversation(Orchestrator(ShoppingAI(MockProvider())))
    initial = conversation.start(principal, language="en").state
    reply = asyncio.run(
        conversation.respond(
            initial,
            principal,
            ConversationTurn(request_id="mock-1", message="I need a dress."),
            expected_version=initial.version,
        )
    )
    assert reply.message == reply.speech_text == "What is your budget in INR?"
    assert reply.state.brain.reasoning_mode == "limited"
