"""Production dialogue entry points; all observations and providers are synthetic."""
import asyncio
from decimal import Decimal
from urllib.parse import parse_qs, urlsplit

import pytest

from shopping_ai import Conversation, ConversationTurn, Orchestrator, Principal, ShoppingAI
from shopping_ai.browser import BrowserTarget
from shopping_ai.conversation import ComparisonSource, ConversationState
from shopping_ai.market import india_store_catalogue, SearchReceipt
from shopping_ai.market_dialogue import MarketDraft
from shopping_ai.providers import MockProvider


def journey(now):
    engine = Conversation(Orchestrator(ShoppingAI(MockProvider(), clock=lambda: now)), stores=india_store_catalogue())
    owner = Principal(owner_id="fixture", session_id="fixture")
    return engine, owner, engine.start(owner, language="en").state


def turn(engine, owner, state, message, **kwargs):
    return asyncio.run(engine.respond(state, owner, ConversationTurn(request_id=f"turn-{state.version}", message=message, **kwargs), expected_version=state.version))


def test_query_refinement_production_path(now):
    engine, owner, state = journey(now)
    for message in ["mujhe lehenga chahiye under 5k", "amazon", "kids"]:
        result = turn(engine, owner, state, message)
        state = result.state
    assert result.status == "ready_for_search"
    query = parse_qs(urlsplit(result.search_tasks[0].url).query)["k"][0]
    assert "girls" in query and "lehenga" in query and "5000" in query
    assert "mujhe" not in query and "chahiye" not in query
    # Test refinement against a finished work checkpoint, not an in-flight job.
    market = state.active_market
    state = engine.accept_market_receipt(state, owner, SearchReceipt(
        search_id=market.search_id, owner_id=owner.owner_id, session_id=owner.session_id,
        task_id=market.tasks[0].task_id, delivery_context=market.delivery_context, status="complete",
    ), expected_version=state.version).state
    refined = turn(engine, owner, state, "blue only")
    next_result = turn(engine, owner, refined.state, "amazon")
    assert next_result.status == "ready_for_search"
    query = parse_qs(urlsplit(next_result.search_tasks[0].url).query)["k"][0]
    assert all(value in query for value in ["girls", "blue", "lehenga", "5000"])


def test_observed_comparison_interrupts_brand_question_without_promoting_page_preferences(now):
    engine, owner, state = journey(now)
    first = turn(engine, owner, state, "blue lehenga for women under 5000")
    state = ConversationState.model_validate(first.state.model_dump() | {"market_draft": MarketDraft(mode="exact"), "awaiting": None})
    source = ComparisonSource(url="https://www.amazon.in/dp/B000000001?size=M", title="Example model AB42 lehenga", document_id="document-1", destination="myntra", attributes={"size": "M", "colour": "blue"})
    result = turn(engine, owner, state, "compare this on Myntra", comparison_source=source, target=BrowserTarget(tab_id=7, document_id="document-1", active=True, window_focused=True))
    assert result.status == "ready_for_search"
    assert len(result.search_tasks) == 1 and result.search_tasks[0].store.store_id == "myntra"
    assert result.state.brain.plan.status == "proposed"
    assert result.state.comparison_source == source
    assert result.state.requirements == state.requirements
    assert result.state.requirements.budget == Decimal("5000")
    assert "unverified candidates" in result.message
    assert result.state.history[-1].text == result.message
    assert "AB42" in result.state.active_market.discovery.query
    assert result.state.active_market.discovery.preferences == {"size": "M", "colour": "blue"}
    assert not result.state.active_market.receipts
    assert ConversationState.model_validate_json(result.state.model_dump_json()).comparison_source == source


@pytest.mark.parametrize("url,destination", [
    ("https://evil.example/dp/B000000001", "myntra"),
    ("https://www.amazon.in/dp/B000000001", "amazon_in"),
    ("https://www.amazon.in/checkout", "myntra"),
])
def test_comparison_source_rejects_wrong_scope(url, destination):
    with pytest.raises(ValueError):
        ComparisonSource(url=url, title="Observed title", document_id="document-1", destination=destination)


def test_comparison_document_mismatch_is_not_a_proposal(now):
    engine, owner, state = journey(now)
    with pytest.raises(ValueError, match="COMPARISON_SOURCE_STALE"):
        turn(engine, owner, state, "compare on Myntra", comparison_source=ComparisonSource(url="https://www.amazon.in/dp/B000000001", title="Observed title", document_id="document-1", destination="myntra"), target=BrowserTarget(tab_id=7, document_id="changed", active=True, window_focused=True))
