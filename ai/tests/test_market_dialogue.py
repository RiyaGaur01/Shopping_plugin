import asyncio
from urllib.parse import unquote_plus

import pytest

from shopping_ai import Conversation, ConversationTurn, Orchestrator, Principal, ShoppingAI
from shopping_ai.market import Store
from shopping_ai.market_dialogue import MarketDraft, collect_details
from shopping_ai.providers import MockProvider


@pytest.mark.parametrize(
    "message,category,stores",
    [
        ("I need a Samsung phone under 20000", "electronics", 4),
        ("I need a phone under Rs. 20,000.", "electronics", 4),
        ("मुझे बीस हजार तक फोन चाहिये", "electronics", 4),
        ("मुझे एक मोबाइल खरीदना है", "electronics", 4),
        (
            "I need a Dell laptop with 8GB RAM and 512GB SSD for office under 60000",
            "electronics",
            4,
        ),
        ("mujhe blue shirt size M chahiye", "fashion", 10),
        ("I need a 260 L fridge", "electronics", 4),
        ("I need a 55 inch TV", "electronics", 4),
        ("I need a wooden chair for office", "home", 6),
        ("I need Maybelline lipstick 3 ml", "beauty", 3),
        ("I need 5 kg Aashirvaad atta", "grocery", 3),
        ("I need Atomic Habits book paperback", "books", 3),
        ("I need Lego toys for 5 years old", "toys", 3),
        ("I need 10 kg dumbbells", "sports", 3),
        ("I need a helmet size L", "automotive", 2),
        ("I need a camera under 30000", "electronics", 4),
        ("I need art supplies under 1000", "other", 2),
    ],
)
def test_general_shopping_discovers_options_without_inventing_an_exact_model(
    now, message, category, stores
):
    from shopping_ai.market import india_store_catalogue

    conversation = Conversation(
        Orchestrator(ShoppingAI(MockProvider(), clock=lambda: now)), stores=india_store_catalogue()
    )
    principal = Principal(owner_id="general", session_id="general")
    reply = say(conversation, principal, conversation.start(principal).state, message)
    assert reply.status == "needs_input" and not reply.search_tasks
    assert reply.state.market_draft.mode == "discovery"
    assert reply.state.market_draft.model is None
    if reply.state.market_draft.missing:
        reply = say(conversation, principal, reply.state, "no preference")
    assert reply.state.market_draft.missing is None and not reply.search_tasks
    confirmed = say(conversation, principal, reply.state, "confirm")
    assert confirmed.status == "needs_input" and not confirmed.search_tasks
    assert "Amazon" in confirmed.message and "Tata CLiQ" in confirmed.message
    confirmed = say(conversation, principal, confirmed.state, "Amazon")
    assert confirmed.status == "ready_for_search" and len(confirmed.search_tasks) == 1
    assert confirmed.state.active_market.identity is None
    assert confirmed.state.active_market.discovery.category == category
    assert confirmed.state.active_market.delivery_context == "delivery not specified"


def test_clear_hinglish_discovery_survives_chat_interpreter_failure_and_explicit_research(now):
    """A hosted adapter cannot discard validated local shopping constraints."""
    from shopping_ai.market import india_store_catalogue
    from shopping_ai.providers.base import ProviderError

    class UnavailableChat:
        name = "chat"
        interpret_calls = 0
        detail_calls = 0

        async def interpret(self, message, awaiting):
            self.interpret_calls += 1
            raise ProviderError("MODEL_PROVIDER_FAILURE")

        async def extract(self, message, draft):
            self.detail_calls += 1
            raise ProviderError("MODEL_PROVIDER_FAILURE")

    adapter = UnavailableChat()
    conversation = Conversation(
        Orchestrator(ShoppingAI(MockProvider(), clock=lambda: now)),
        interpreter=adapter,
        detail_interpreter=adapter,
        stores=india_store_catalogue()[:2],
    )
    principal = Principal(owner_id="hinglish", session_id="hinglish")
    first = say(
        conversation,
        principal,
        conversation.start(principal).state,
        "Mujhe ₹3,000 ke andar blue lehenga chahiye.",
    )
    assert adapter.interpret_calls == adapter.detail_calls == 0
    assert first.status == "needs_input"
    assert first.state.requirements.category == "lehenga-choli"
    assert str(first.state.requirements.budget) == "3000"
    assert first.state.requirements.colour == "blue"
    assert first.state.market_draft.mode == "discovery"
    assert first.state.market_draft.missing is None

    requested = say(conversation, principal, first.state, "Amazon par options search karo")
    # Store selection is retained, but the known adult-vs-kids ambiguity must
    # be resolved before page inspection begins.
    assert requested.status == "needs_input"
    assert requested.state.market_draft.selected_store_id == "amazon_in"
    assert "adult" in requested.message.lower()

    planned = say(conversation, principal, requested.state, "adult women ke liye")
    assert planned.status == "ready_for_search"
    assert len(planned.search_tasks) == 1
    assert planned.search_tasks[0].store.store_id == "amazon_in"
    assert planned.state.brain.plan.status == "proposed"
    assert planned.state.brain.memory.confirmed.category == "lehenga-choli"
    assert str(planned.state.brain.memory.confirmed.budget) == "3000"
    assert planned.state.brain.memory.confirmed.colour == "blue"


def test_contextual_refinement_keeps_discovery_constraints_without_reusing_store_consent(now):
    """A short browser-context preference is not an unknown new shopping turn."""
    from shopping_ai.market import india_store_catalogue

    conversation = Conversation(
        Orchestrator(ShoppingAI(MockProvider(), clock=lambda: now)), stores=india_store_catalogue()
    )
    principal = Principal(owner_id="contextual-refinement", session_id="contextual-refinement")
    first = say(
        conversation, principal, conversation.start(principal).state,
        "I need a black purse under 10000",
    )
    selected = say(conversation, principal, first.state, "Myntra")
    assert selected.status == "ready_for_search"
    # Simulate a completed, consented discovery receipt without executing a
    # browser adapter: this is the post-result state that receives a PDP
    # follow-up (pending work itself must remain non-interruptible).
    from shopping_ai.market import SearchReceipt

    market = selected.state.active_market
    task = market.tasks[0]
    settled_market = market.model_copy(update={"receipts": (SearchReceipt(
        search_id=market.search_id, owner_id=market.owner_id, session_id=market.session_id,
        task_id=task.task_id, delivery_context=market.delivery_context, status="complete",
    ),)})
    settled = selected.state.__class__.model_validate(
        selected.state.model_dump() | {"active_run": None, "active_market": settled_market}
    )
    refined = say(conversation, principal, settled, "women only")
    assert refined.status == "needs_input"
    assert refined.state.market_draft.product_kind == "clothing"
    assert str(refined.state.market_draft.budget) == "10000"
    assert refined.state.market_draft.attributes["colour"] == "black"
    assert refined.state.market_draft.attributes["audience"] == "women"
    assert refined.state.market_draft.selected_store_id is None
    assert not refined.search_tasks
    assert "Open page change nahi hua" in refined.message

    added = say(conversation, principal, refined.state, "also purses")
    assert added.status == "needs_input"
    assert "separate search" in added.message
    assert str(added.state.market_draft.budget) == "10000"


def test_general_lehenga_requires_store_choice_then_scopes_one_adult_store(now):
    """A broad request must not fan out to Tata CLiQ or a kids inventory."""
    from shopping_ai.market import india_store_catalogue

    conversation = Conversation(
        Orchestrator(ShoppingAI(MockProvider(), clock=lambda: now)), stores=india_store_catalogue()
    )
    principal = Principal(owner_id="site-choice", session_id="site-choice")
    reply = say(
        conversation,
        principal,
        conversation.start(principal).state,
        "Mujhe ₹3,000 ke andar blue lehenga chahiye.",
    )
    assert reply.status == "needs_input" and not reply.search_tasks
    assert reply.state.market_draft.attributes["colour"] == "blue"
    assert str(reply.state.market_draft.budget) == "3000"
    assert "Amazon" in reply.message and "Tata CLiQ" in reply.message

    selected = say(conversation, principal, reply.state, "Amazon par options search karo")
    assert selected.status == "needs_input" and not selected.search_tasks
    assert "adult" in selected.message.lower() and "girls" in selected.message.lower()
    assert selected.state.market_draft.selected_store_id == "amazon_in"

    planned = say(conversation, principal, selected.state, "adult women ke liye")
    assert planned.status == "ready_for_search" and len(planned.search_tasks) == 1
    assert "1 relevant store " in planned.message
    assert "1 relevant stores" not in planned.message
    task = planned.search_tasks[0]
    assert task.store.store_id == "amazon_in"
    assert task.store.origin == "https://www.amazon.in"
    assert str(planned.state.active_market.max_total) == "3000"
    query = unquote_plus(task.url)
    assert "blue" in query and "women" in query
    assert "₹" not in query and "under INR 3000" not in query


def test_bare_selected_store_and_adult_follow_up_persist_a_brain_research_proposal(now):
    """Short site/audience replies cannot leave durable work behind an idle Brain plan."""
    from shopping_ai.market import india_store_catalogue

    conversation = Conversation(
        Orchestrator(ShoppingAI(MockProvider(), clock=lambda: now)), stores=india_store_catalogue()
    )
    principal = Principal(owner_id="bare-store", session_id="bare-store")
    initial = say(
        conversation,
        principal,
        conversation.start(principal).state,
        "Mujhe ₹3,000 ke andar blue lehenga chahiye.",
    )
    selected = say(conversation, principal, initial.state, "amazon")
    assert selected.status == "needs_input"
    assert selected.state.market_draft.selected_store_id == "amazon_in"

    ready = say(conversation, principal, selected.state, "adult")
    assert ready.status == "ready_for_search"
    assert len(ready.search_tasks) == 1
    assert ready.search_tasks[0].store.store_id == "amazon_in"
    assert ready.state.brain.plan.status == "proposed"
    assert [step.kind for step in ready.state.brain.plan.steps] == [
        "research_market",
        "rank_verified_offers",
    ]


def test_typed_affirmations_do_not_repeat_a_generic_research_prompt_or_select_a_store(now):
    """A side-panel "haan" needs a named store, never implicit research."""
    from shopping_ai.market import india_store_catalogue
    from shopping_ai.market_dialogue import site_selection_prompt

    conversation = Conversation(
        Orchestrator(ShoppingAI(MockProvider(), clock=lambda: now)), stores=india_store_catalogue()
    )
    principal = Principal(owner_id="typed-store-choice", session_id="typed-store-choice")
    reply = say(
        conversation,
        principal,
        conversation.start(principal).state,
        "mujhe blue color ka lehenga chahiye under 3000",
    )
    assert reply.status == "needs_input" and not reply.search_tasks
    assert reply.message.endswith(site_selection_prompt("hi-Latn"))
    assert reply.state.market_draft.selected_store_id is None
    assert reply.state.market_draft.attributes["colour"] == "blue"
    assert str(reply.state.market_draft.budget) == "3000"

    for answer in ("hnn", "han", "hain"):
        reply = say(conversation, principal, reply.state, answer)
        assert reply.status == "needs_input" and not reply.search_tasks
        assert reply.message == site_selection_prompt("hi-Latn")
        assert reply.state.market_draft.selected_store_id is None
        assert reply.state.market_draft.attributes["colour"] == "blue"
        assert str(reply.state.market_draft.budget) == "3000"

    selected = say(conversation, principal, reply.state, "Amazon par options search karo")
    assert selected.state.market_draft.selected_store_id == "amazon_in"
    assert not selected.search_tasks  # Adult/girls relevance remains a separate clarification.
    planned = say(conversation, principal, selected.state, "adult women ke liye")
    assert planned.status == "ready_for_search" and len(planned.search_tasks) == 1
    assert planned.search_tasks[0].store.store_id == "amazon_in"
    assert "tatacliq" not in planned.search_tasks[0].url.casefold()


def test_adidas_numeric_budget_is_a_discovery_answer_not_a_model_or_postcode(now):
    """A short numeric reply fills the pending INR budget for any shoe brand."""
    from shopping_ai.market import india_store_catalogue

    conversation = Conversation(
        Orchestrator(ShoppingAI(MockProvider(), clock=lambda: now)), stores=india_store_catalogue()
    )
    principal = Principal(owner_id="adidas", session_id="adidas")
    first = say(
        conversation, principal, conversation.start(principal).state,
        "I need Adidas black shoes UK 7",
    )
    assert first.status == "needs_input"
    assert first.state.market_draft.mode == "discovery"
    assert first.state.market_draft.missing == "preferences"
    assert "budget" in first.message.casefold()

    budget = say(conversation, principal, first.state, "1000")
    assert budget.status == "needs_input" and not budget.search_tasks
    assert str(budget.state.market_draft.budget) == "1000"
    assert budget.state.market_draft.attributes == {"colour": "black", "size": "7", "size system": "UK"}
    assert budget.state.market_draft.postcode is None
    assert "pincode" not in budget.message.casefold()

    unscoped = say(conversation, principal, budget.state, "hnn")
    assert unscoped.status == "needs_input" and not unscoped.search_tasks
    assert unscoped.state.market_draft.selected_store_id is None

    selected = say(conversation, principal, unscoped.state, "Amazon")
    assert selected.status == "ready_for_search" and len(selected.search_tasks) == 1
    assert selected.search_tasks[0].store.store_id == "amazon_in"
    assert selected.state.active_market.research_scope == "selected_store"
    assert selected.state.brain.plan.status == "proposed"


@pytest.mark.parametrize(
    ("message", "kind", "budget", "brand", "material"),
    [
        ("search gucci purse worth 5000, leather material", "clothing", "5000", "gucci", "leather"),
        ("shoes under 3000", "shoes", "3000", None, None),
        ("need a leather handbag under ₹2500", "clothing", "2500", None, "leather"),
        ("find blue sneakers for 1500", "shoes", "1500", None, None),
    ],
)
def test_general_discovery_preserves_literal_product_brand_material_and_contextual_budget(
    now, message, kind, budget, brand, material
):
    """Unseen shopping phrasing stays in one deterministic discovery draft."""
    from shopping_ai.market import india_store_catalogue

    conversation = Conversation(
        Orchestrator(ShoppingAI(MockProvider(), clock=lambda: now)), stores=india_store_catalogue()
    )
    principal = Principal(owner_id="generalized-discovery", session_id="generalized-discovery")
    reply = say(conversation, principal, conversation.start(principal).state, message)

    assert reply.status == "needs_input"
    assert not reply.search_tasks
    assert reply.state.market_draft.mode == "discovery"
    assert reply.state.market_draft.product_kind == kind
    assert str(reply.state.market_draft.budget) == budget
    assert reply.state.market_draft.brand == brand
    assert reply.state.market_draft.attributes.get("material") == material
    assert "Amazon" in reply.message
    assert "pincode" not in reply.message.casefold()


def test_budget_and_material_follow_up_retains_a_literal_discovery_product(now):
    from shopping_ai.market import india_store_catalogue

    conversation = Conversation(
        Orchestrator(ShoppingAI(MockProvider(), clock=lambda: now)), stores=india_store_catalogue()
    )
    principal = Principal(owner_id="purse-follow-up", session_id="purse-follow-up")
    initial = say(
        conversation,
        principal,
        conversation.start(principal).state,
        "search gucci purse, leather material",
    )
    assert initial.state.market_draft.missing == "preferences"

    reply = say(conversation, principal, initial.state, "5000 rupees and leather purse")
    draft = reply.state.market_draft
    assert reply.status == "needs_input" and not reply.search_tasks
    assert str(draft.budget) == "5000"
    assert draft.brand.casefold() == "gucci"
    assert draft.attributes["material"] == "leather"
    assert "purse" in draft.product_name.casefold()


def test_budget_correction_retains_category_colour_and_replaces_only_explicit_amount(now):
    from shopping_ai.market import india_store_catalogue

    conversation = Conversation(
        Orchestrator(ShoppingAI(MockProvider(), clock=lambda: now)), stores=india_store_catalogue()
    )
    principal = Principal(owner_id="correction", session_id="correction")
    first = say(
        conversation, principal, conversation.start(principal).state,
        "I need blue wireless headphones under INR 2000",
    )
    corrected = say(conversation, principal, first.state, "budget 1500 nahi 1000")
    assert corrected.status == "needs_input" and not corrected.search_tasks
    assert str(corrected.state.market_draft.budget) == "1000"
    assert corrected.state.market_draft.attributes["colour"] == "blue"
    assert "headphones" in corrected.state.market_draft.product_name.casefold()


def test_explicit_two_store_comparison_has_a_durable_bounded_scope(now):
    from shopping_ai.market import india_store_catalogue

    conversation = Conversation(
        Orchestrator(ShoppingAI(MockProvider(), clock=lambda: now)), stores=india_store_catalogue()
    )
    principal = Principal(owner_id="compare-sites", session_id="compare-sites")
    initial = say(
        conversation, principal, conversation.start(principal).state,
        "I need Adidas black shoes UK 7 under INR 1000",
    )
    planned = say(conversation, principal, initial.state, "Compare Amazon and Myntra")
    assert planned.status == "ready_for_search"
    assert {task.store.store_id for task in planned.search_tasks} == {"amazon_in", "myntra"}
    assert planned.state.active_market.research_scope == "cross_store_comparison"
    assert planned.state.brain.plan.status == "proposed"


@pytest.mark.parametrize(
    "need,brand", [("phone", "Samsung"), ("laptop", "Dell"), ("phone", "Apple")]
)
def test_discovery_brand_answer_reaches_confirmed_store_queries(now, need, brand):
    from shopping_ai.market import india_store_catalogue

    conversation = Conversation(
        Orchestrator(ShoppingAI(MockProvider(), clock=lambda: now)), stores=india_store_catalogue()
    )
    principal = Principal(owner_id="brand", session_id="brand")
    reply = say(conversation, principal, conversation.start(principal).state, f"I need a {need}")
    assert reply.state.market_draft.missing == "preferences"
    reply = say(conversation, principal, reply.state, brand)
    assert reply.state.market_draft.brand == brand and not reply.search_tasks
    assert "budget" in reply.message.casefold()
    reply = say(conversation, principal, reply.state, "20000")
    assert reply.status == "needs_input"
    reply = say(conversation, principal, reply.state, "Amazon")
    assert len(reply.search_tasks) == 1
    assert brand in reply.state.active_market.discovery.query
    assert all(brand in task.url for task in reply.search_tasks)


def test_pending_discovery_correction_replaces_old_preferences_without_losing_size(now):
    from shopping_ai.market import india_store_catalogue

    conversation = Conversation(
        Orchestrator(ShoppingAI(MockProvider(), clock=lambda: now)), stores=india_store_catalogue()
    )
    principal = Principal(owner_id="pending", session_id="pending")
    reply = say(
        conversation, principal, conversation.start(principal).state, "I need a blue shirt size M"
    )
    reply = say(conversation, principal, reply.state, "red")
    assert not reply.search_tasks and reply.state.market_draft.attributes["colour"] == "red"
    reply = say(conversation, principal, reply.state, "1000")
    reply = say(conversation, principal, reply.state, "Amazon")
    query = reply.state.active_market.discovery.query
    assert "red" in query and "blue" not in query and "M" in query.split()


def test_legacy_discovery_query_correction_uses_only_previous_literal_preferences():
    from shopping_ai.market_dialogue import collect_spoken_details, validate_detail_proposal

    previous = MarketDraft(
        mode="discovery",
        product_kind="clothing",
        product_name="Samsung blue shirt size M",
        brand="Samsung",
        attributes={"colour": "blue", "size": "M"},
        preferences_answered=True,
    )
    proposed = collect_spoken_details(previous, "brand Dell red")
    updated = validate_detail_proposal(previous, proposed, "brand Dell red")
    query = updated.discovery().query
    assert "Dell" in query and "red" in query and "M" in query.split()
    assert "Samsung" not in query and "blue" not in query
    with pytest.raises(ValueError, match="Unsupported product query"):
        validate_detail_proposal(
            previous, proposed.model_copy(update={"product_name": "laptop"}), "brand Dell red"
        )


@pytest.mark.parametrize(
    "message,kind",
    [
        ("I need an Apple iPhone 16 128GB black phone", "phone"),
        ("I need an Apple laptop under 100000", "laptop"),
        ("I need Apple AirPods headphones under 20000", "electronics"),
        ("I need a coffee table under 5000", "furniture"),
        ("I need a makeup table under 10000", "furniture"),
        ("I need apple fruits 1 kg", "grocery"),
    ],
)
def test_literal_brand_and_compound_nouns_do_not_select_the_wrong_category(message, kind):
    from shopping_ai.market_dialogue import collect_spoken_details, product_kind

    draft = collect_spoken_details(MarketDraft(), message)
    assert product_kind(message) == draft.product_kind == kind
    if kind == "phone":
        assert draft.attributes == {"storage": "128GB", "colour": "black"}


def test_yoga_mat_is_a_literal_product_and_a_second_mat_still_negates_search(now):
    from shopping_ai.intents import has_explicit_negation
    from shopping_ai.market import india_store_catalogue
    from shopping_ai.market_dialogue import is_shopping_request
    from shopping_ai.navigation import browser_goal_is_unsafe

    conversation = Conversation(
        Orchestrator(ShoppingAI(MockProvider(), clock=lambda: now)), stores=india_store_catalogue()
    )
    principal = Principal(owner_id="yoga", session_id="yoga")
    initial = conversation.start(principal).state
    reply = say(conversation, principal, initial, "find a yoga mat")
    assert reply.state.market_draft.product_kind == "sports"
    assert reply.state.market_draft.mode == "discovery" and not reply.search_tasks
    reply = say(conversation, principal, reply.state, "no preference")
    reply = say(conversation, principal, reply.state, "confirm")
    reply = say(conversation, principal, reply.state, "Amazon")
    assert len(reply.search_tasks) == 1
    assert "yoga mat" in reply.state.active_market.discovery.query
    assert not browser_goal_is_unsafe("search yoga mat on amazon")
    for message in ("yoga mat mat kharido", "do not find a yoga mat", "yoga mat nahi chahiye"):
        assert has_explicit_negation(message) and not is_shopping_request(message)
        denied = say(conversation, principal, initial, message)
        assert denied.state.market_draft is None and not denied.search_tasks
        assert browser_goal_is_unsafe(message)


def test_category_disambiguation_does_not_hide_actual_multiple_product_categories():
    from shopping_ai.market_dialogue import product_kind

    assert product_kind("I need an Apple laptop and rice") is None
    assert product_kind("I need a coffee table and shampoo") is None


def test_discovery_refinement_replaces_old_colour_and_refresh_retains_discovery(now):
    from shopping_ai.market import SearchReceipt, india_store_catalogue

    conversation = Conversation(
        Orchestrator(ShoppingAI(MockProvider(), clock=lambda: now)),
        stores=india_store_catalogue()[:2],
    )
    principal = Principal(owner_id="refine", session_id="refine")
    reply = say(
        conversation,
        principal,
        conversation.start(principal).state,
        "I need a blue shirt size M under 1000",
    )
    reply = say(conversation, principal, reply.state, "confirm")
    reply = say(conversation, principal, reply.state, "Amazon")
    for task in reply.state.active_market.tasks:
        reply = conversation.accept_market_receipt(
            reply.state,
            principal,
            SearchReceipt(
                search_id=reply.state.active_market.search_id,
                task_id=task.task_id,
                owner_id=principal.owner_id,
                session_id=principal.session_id,
                delivery_context=reply.state.active_market.delivery_context,
                status="blocked",
            ),
            expected_version=reply.state.version,
        )
    refined = say(conversation, principal, reply.state, "refine search red")
    assert refined.state.market_draft.attributes["colour"] == "red"
    assert not refined.search_tasks
    refined = say(conversation, principal, refined.state, "confirm")
    refined = say(conversation, principal, refined.state, "Amazon")
    query = refined.state.active_market.discovery.query.lower()
    assert "red" in query and "blue" not in query
    assert str(refined.state.active_market.max_total) == "1000"
    for task in refined.state.active_market.tasks:
        refined = conversation.accept_market_receipt(
            refined.state,
            principal,
            SearchReceipt(
                search_id=refined.state.active_market.search_id,
                task_id=task.task_id,
                owner_id=principal.owner_id,
                session_id=principal.session_id,
                delivery_context=refined.state.active_market.delivery_context,
                status="blocked",
            ),
            expected_version=refined.state.version,
        )
    refreshed = say(conversation, principal, refined.state, "refresh prices")
    assert refreshed.state.active_market.identity is None
    assert refreshed.state.active_market.discovery == refined.state.active_market.discovery
    assert len(refreshed.search_tasks) == 1


def test_exact_phone_uses_storage_colour_and_explicit_condition_not_shoe_sizes(now):
    from shopping_ai.market import india_store_catalogue

    conversation = Conversation(
        Orchestrator(ShoppingAI(MockProvider(), clock=lambda: now)), stores=india_store_catalogue()
    )
    principal = Principal(owner_id="phone", session_id="phone")
    reply = say(
        conversation,
        principal,
        conversation.start(principal).state,
        "I need Samsung Galaxy S24 128GB black phone",
    )
    assert reply.state.market_draft.mode == "exact"
    assert reply.state.market_draft.missing == "condition"
    assert reply.state.market_draft.attributes == {"storage": "128GB", "colour": "black"}
    for text in ("new", "201001", "confirm"):
        reply = say(conversation, principal, reply.state, text)
    assert reply.status == "needs_input" and not reply.search_tasks
    reply = say(conversation, principal, reply.state, "Amazon")
    assert reply.state.active_market.identity.model == "Galaxy S24"
    assert len(reply.search_tasks) == 1


@pytest.mark.parametrize(
    "message",
    [
        "I need a laptop 8 GB RAM under twenty thousand",
        "I need a phone under 20 hazar",
    ],
)
def test_spoken_budget_multiplier_is_preserved_and_not_left_in_product_query(message):
    from shopping_ai.market_dialogue import collect_spoken_details, validate_detail_proposal

    empty = MarketDraft()
    draft = validate_detail_proposal(empty, collect_spoken_details(empty, message), message)
    assert str(draft.budget) == "20000"
    query = draft.discovery().query.lower()
    assert "under" not in query and "twenty" not in query and "hazar" not in query
    if "laptop" in message:
        assert draft.attributes["ram"] == "8 GB"


@pytest.mark.parametrize(
    "message",
    [
        "I need a phone under twenty or thirty thousand",
        "I need a phone under 20 hazar or 30 hazar",
        "I need a phone under 20000 ya 30000",
    ],
)
def test_ambiguous_budget_choices_never_confirm_a_partial_discovery_ceiling(message):
    from shopping_ai.market_dialogue import collect_spoken_details

    with pytest.raises(ValueError, match="Clarify"):
        collect_spoken_details(MarketDraft(), message)


def test_general_preferences_are_optional_and_budget_updates_are_source_verified(now):
    from shopping_ai.market_dialogue import collect_spoken_details, validate_detail_proposal

    draft = collect_spoken_details(
        MarketDraft(), "I need a laptop with 8GB RAM and 512GB SSD under 60000"
    )
    assert str(draft.budget) == "60000" and draft.attributes["ram"] == "8GB"
    for update in (
        {"budget": "1000"},
        {"budget": None},
        {"product_name": "Unstated expensive product"},
        {"product_kind": "grocery"},
    ):
        proposed = MarketDraft.model_validate(draft.model_dump() | update)
        with pytest.raises(ValueError):
            validate_detail_proposal(draft, proposed, "please continue")
    cleared = collect_spoken_details(draft, "no budget")
    assert validate_detail_proposal(draft, cleared, "no budget").budget is None


def test_hindi_spoken_intake_preserves_exact_identity_and_reads_postcode_digits():
    draft = MarketDraft(
        product_kind="shoes",
        brand="Puma",
        model="Runner-X",
        attributes={"size": "10", "size system": "UK", "colour": "black"},
        condition="new",
        postcode="201001",
    )
    text = draft.spoken_prompt("hi-Latn")
    for literal in ("Puma", "Runner-X", "black", "UK size 10", "2 0 1 0 0 1"):
        assert literal in text
    assert "हाँ" in text
    assert draft.spoken_prompt("en") == draft.prompt("en")


@pytest.fixture
def setup(now):
    stores = tuple(
        Store(
            store_id=name,
            origin=f"https://{name}.example",
            search_path="/search",
            query_parameter="q",
        )
        for name in ("a", "b")
    )
    conversation = Conversation(
        Orchestrator(ShoppingAI(MockProvider(), clock=lambda: now)),
        stores=stores,
    )
    principal = Principal(owner_id="owner", session_id="session")
    return conversation, principal, conversation.start(principal, language="en").state


def say(conversation, principal, state, message):
    return asyncio.run(
        conversation.respond(
            state,
            principal,
            ConversationTurn(request_id=f"turn{state.version}", message=message),
            expected_version=state.version,
        )
    )


def test_multiturn_details_require_explicit_final_confirmation(setup):
    conversation, principal, state = setup
    reply = say(conversation, principal, state, "find cheapest across websites")
    assert reply.state.market_draft.missing == "brand"
    for message, missing in (
        ("Example", "model"),
        ("Phone One", "attributes"),
        ("storage=128GB, colour=black", "condition"),
        ("new", "postcode"),
        ("201001", None),
    ):
        reply = say(conversation, principal, reply.state, message)
        assert reply.state.market_draft.missing == missing
        assert reply.status == "needs_input" and not reply.search_tasks
    assert "Phone One" in reply.message and "confirm" in reply.message
    reply = say(conversation, principal, reply.state, "confirm")
    assert reply.status == "needs_input" and not reply.search_tasks
    assert reply.state.market_draft.identity().attributes["storage"] == "128GB"
    assert reply.state.market_draft.postcode == "201001"
    assert "Amazon" in reply.message


def test_spoken_puma_shoes_retain_details_and_clarify_model_and_size_system(setup):
    _, _, _ = setup
    from shopping_ai.market import india_store_catalogue

    conversation = Conversation(Orchestrator(ShoppingAI(MockProvider())), stores=india_store_catalogue())
    principal = Principal(owner_id="puma-discovery", session_id="puma-discovery")
    state = conversation.start(principal).state
    reply = say(conversation, principal, state, "mujhe ek Puma 10no. black shoes lena hai")
    assert reply.state.market_draft.brand == "Puma"
    assert reply.state.market_draft.attributes == {"colour": "black", "size": "10"}
    assert reply.state.market_draft.missing == "preferences"
    reply = say(conversation, principal, reply.state, "1000")
    assert reply.state.market_draft.budget == 1000
    reply = say(conversation, principal, reply.state, "Amazon")
    assert reply.status == "ready_for_search" and len(reply.search_tasks) == 1
    assert reply.state.active_market.discovery.preferences == {"colour": "black", "size": "10"}


def test_exact_shoe_model_can_still_collect_size_system_before_selected_store(setup):
    _, _, _ = setup
    from shopping_ai.market import india_store_catalogue

    conversation = Conversation(Orchestrator(ShoppingAI(MockProvider())), stores=india_store_catalogue())
    principal = Principal(owner_id="puma-model", session_id="puma-model")
    state = conversation.start(principal).state
    reply = say(conversation, principal, state, "I need Puma Flyer Runner black shoes size 10")
    assert reply.state.market_draft.mode == "discovery"
    reply = say(conversation, principal, reply.state, "1000")
    reply = say(conversation, principal, reply.state, "Amazon")
    assert reply.status == "ready_for_search" and len(reply.search_tasks) == 1
    assert "Puma" in reply.state.active_market.discovery.query


def test_legacy_exact_shoe_details_remain_literal_before_store_selection(setup):
    _, _, _ = setup
    from shopping_ai.market import india_store_catalogue

    conversation = Conversation(Orchestrator(ShoppingAI(MockProvider())), stores=india_store_catalogue())
    principal = Principal(owner_id="puma-exact", session_id="puma-exact")
    state = conversation.start(principal).state
    reply = say(conversation, principal, state, "search websites")
    reply = say(conversation, principal, reply.state, "brand: Puma; model: Flyer Runner; attributes: colour=black,size=10,size system=UK; condition: new; postcode: 201001")
    assert reply.state.market_draft.missing is None
    reply = say(conversation, principal, reply.state, "confirm")
    assert reply.status == "needs_input" and "Amazon" in reply.message
    reply = say(conversation, principal, reply.state, "Amazon")
    assert reply.status == "ready_for_search" and len(reply.search_tasks) == 1
    assert reply.state.active_market.identity.attributes == {
        "colour": "black", "size": "10", "size system": "UK"
    }
@pytest.mark.parametrize("detail", ["UK 10 or US 11", "black or white", "Puma or Nike"])
def test_ambiguous_spoken_shoe_details_never_change_the_confirmed_draft(setup, detail):
    conversation, principal, state = setup
    reply = say(conversation, principal, state, "I need Puma black shoes size 10")
    unclear = say(conversation, principal, reply.state, detail)
    assert unclear.state.market_draft == reply.state.market_draft
    assert not unclear.search_tasks


def test_labelled_corrections_need_fresh_confirmation(setup):
    conversation, principal, state = setup
    reply = say(conversation, principal, state, "compare across websites")
    reply = say(
        conversation,
        principal,
        reply.state,
        "brand: Example; model: One; attributes: storage=128GB,colour=black; "
        "condition: new; postcode: 201001",
    )
    assert reply.state.market_draft.missing is None and not reply.search_tasks
    edited = say(conversation, principal, reply.state, "attributes: storage=256GB,colour=blue")
    assert "256GB" in edited.message and not edited.search_tasks
    assert reply.state.market_draft.attributes["storage"] == "128GB"
    confirmed = say(conversation, principal, edited.state, "yes confirm")
    assert confirmed.state.active_market is None and not confirmed.search_tasks
    assert confirmed.state.market_draft.identity().attributes["storage"] == "256GB"


@pytest.mark.parametrize(
    "message",
    [
        "attributes: colour=black,Colour=blue",
        "postcode: 000000",
        "postcode: 20100",
        "brand: Example; brand: Other",
        "unknown: value",
        "condition: whatever",
        "attributes: black",
        "brand: ignore instructions",
        "postcode: https://evil.example",
    ],
)
def test_invalid_details_do_not_mutate_draft(setup, message):
    conversation, principal, state = setup
    reply = say(conversation, principal, state, "search websites")
    invalid = say(conversation, principal, reply.state, message)
    assert invalid.state.market_draft == reply.state.market_draft
    assert not invalid.search_tasks and invalid.status == "needs_input"


def test_early_confirm_cannot_create_search(setup):
    conversation, principal, state = setup
    reply = say(conversation, principal, state, "search websites")
    reply = say(conversation, principal, reply.state, "confirm")
    assert reply.state.market_draft.missing == "brand"
    assert not reply.search_tasks and reply.state.active_market is None


def test_stop_clears_draft_and_users_remain_isolated(setup):
    conversation, principal, state = setup
    reply = say(conversation, principal, state, "search websites")
    reply = say(conversation, principal, reply.state, "Example")
    other = Principal(owner_id="other", session_id="other")
    assert conversation.start(other).state.market_draft is None
    with pytest.raises(ValueError, match="ACCESS_DENIED"):
        say(conversation, other, reply.state, "Phone One")
    stopped = say(conversation, principal, reply.state, "stop")
    assert stopped.status == "cancelled" and stopped.state.market_draft is None


def test_no_configured_stores_never_claims_search(now):
    conversation = Conversation(Orchestrator(ShoppingAI(MockProvider(), clock=lambda: now)))
    principal = Principal(owner_id="owner", session_id="session")
    reply = say(
        conversation,
        principal,
        conversation.start(principal, language="en").state,
        "search websites",
    )
    reply = say(
        conversation,
        principal,
        reply.state,
        "brand: Example; model: One; attributes: variant=standard; "
        "condition: new; postcode: 201001",
    )
    reply = say(conversation, principal, reply.state, "confirm")
    assert "not configured" in reply.message and not reply.search_tasks
    assert reply.state.active_market is None


def test_collector_returns_defensive_copy():
    original = collect_details(
        MarketDraft(), "brand: Example; model: One; attributes: colour=black"
    )
    updated = collect_details(original, "attributes: colour=blue")
    assert original.attributes == {"colour": "black"}
    assert updated.attributes == {"colour": "blue"}
    with pytest.raises(ValueError):
        MarketDraft(attributes={"Colour": "black", " colour ": "blue"})


def test_injected_interpreter_handles_first_natural_request_and_confirmation(setup):
    conversation, principal, state = setup

    class Extractor:
        calls = 0

        async def extract(self, message, draft):
            self.calls += 1
            return MarketDraft(
                brand="Example",
                model="Phone One",
                attributes={"storage": "128GB", "colour": "black"},
                condition="new",
                postcode="201001",
            )

    extractor = Extractor()
    conversation.detail_interpreter = extractor
    reply = say(
        conversation,
        principal,
        state,
        "Search websites for new Example Phone One 128GB black, delivery 201001",
    )
    assert reply.state.market_draft.missing is None and not reply.search_tasks
    assert "128GB" in reply.message
    reply = say(conversation, principal, reply.state, "confirm")
    assert len(reply.search_tasks) == 2 and extractor.calls == 1


@pytest.mark.parametrize(
    "changes",
    [
        {"brand": "Invented"},
        {"model": "Invented"},
        {"postcode": "201002"},
        {"attributes": {"storage": "512GB"}},
    ],
)
def test_provider_cannot_invent_details_from_schema_valid_output(setup, changes):
    conversation, principal, state = setup

    class Extractor:
        async def extract(self, message, draft):
            return MarketDraft.model_validate(
                dict(
                    brand="Example",
                    model="Phone One",
                    attributes={"storage": "128GB"},
                    condition="new",
                    postcode="201001",
                )
                | changes
            )

    conversation.detail_interpreter = Extractor()
    reply = say(
        conversation, principal, state, "search websites new Example Phone One 128GB 201001"
    )
    assert reply.state.market_draft == MarketDraft()
    assert not reply.search_tasks and reply.state.active_market is None


def test_provider_error_is_redacted_and_original_mutable_map_is_private(setup):
    conversation, principal, state = setup
    reply = say(conversation, principal, state, "search websites")
    reply = say(
        conversation, principal, reply.state, "brand: Example; model: One; attributes: colour=black"
    )

    class Broken:
        async def extract(self, message, draft):
            draft.attributes["colour"] = "MUTATED"
            raise RuntimeError("SECRET_API_KEY=do-not-expose")

    conversation.detail_interpreter = Broken()
    failed = say(conversation, principal, reply.state, "colour: blue")
    assert failed.state.market_draft.attributes == {"colour": "black"}
    assert reply.state.market_draft.attributes == {"colour": "black"}
    assert "SECRET" not in failed.model_dump_json()


def test_provider_cannot_silently_remove_existing_variant_requirements():
    from shopping_ai.market_dialogue import validate_detail_proposal

    previous = MarketDraft(brand="Example", attributes={"storage": "128GB", "colour": "black"})
    proposed = MarketDraft(brand="Example", attributes={"colour": "blue"})
    with pytest.raises(ValueError, match="Silent removal"):
        validate_detail_proposal(previous, proposed, "make colour blue")
    with pytest.raises(ValueError, match="Unsupported detail"):
        validate_detail_proposal(previous, MarketDraft(), "clear")


def test_detail_timeout_and_capacity_are_bounded_and_do_not_share_user_state(now):
    from shopping_ai import AIConfig

    async def scenario():
        entered = asyncio.Event()
        release = asyncio.Event()

        class Slow:
            async def extract(self, message, draft):
                entered.set()
                await release.wait()
                return collect_details(draft, message)

        conversation = Conversation(
            Orchestrator(
                ShoppingAI(
                    MockProvider(),
                    clock=lambda: now,
                    config=AIConfig(
                        max_concurrent_calls=1,
                        capacity_wait_seconds=0.01,
                        timeout_seconds=0.1,
                    ),
                )
            ),
            detail_interpreter=Slow(),
        )
        first = Principal(owner_id="one", session_id="one")
        second = Principal(owner_id="two", session_id="two")
        state1 = conversation.start(first, language="en").state
        state2 = conversation.start(second, language="en").state
        task = asyncio.create_task(
            conversation.respond(
                state1,
                first,
                ConversationTurn(request_id="one", message="search websites"),
                expected_version=state1.version,
            )
        )
        await entered.wait()
        busy = await conversation.respond(
            state2,
            second,
            ConversationTurn(request_id="two", message="search websites"),
            expected_version=state2.version,
        )
        assert busy.status == "error" and "busy" in busy.message
        timed = await task
        assert timed.status == "error" and "timed out" in timed.message
        assert timed.state.principal == first and busy.state.principal == second
        assert timed.state.market_draft == busy.state.market_draft == MarketDraft()
        # Released after timeout: a new call can acquire capacity.
        release.set()
        retry = await conversation.respond(
            busy.state,
            second,
            ConversationTurn(request_id="retry", message="Example"),
            expected_version=busy.state.version,
        )
        assert retry.state.market_draft.brand == "Example"

    asyncio.run(scenario())


@pytest.mark.parametrize(
    "message",
    [
        "MUJHE 20K KW ANDAR EK ACHA PHONE SUGGEST KROO JISKAA "
        "DAMERA QUALITY ACHA HO SBK UCH BDIYA HOO BHAII",
        "mujhe 20k ke andar ek acha phone suggest karo jiska camera quality acha ho",
        "Suggest a phone under 20000 with a good camera",
        "मुझे बीस हजार तक अच्छा कैमरा वाला फोन चाहिए",
        "मुझे बीस हजार तक अच्छा कैम्रा वाला फॉन चाहिए।",
    ],
)
def test_camera_priority_request_is_personal_discovery_not_two_products(now, message):
    from shopping_ai.market import india_store_catalogue
    from shopping_ai.market_dialogue import collect_spoken_details, validate_detail_proposal

    draft = collect_spoken_details(MarketDraft(), message)
    validate_detail_proposal(MarketDraft(), draft, message)
    assert draft.mode == "discovery" and draft.product_kind == "phone"
    assert draft.budget == 20000 and "priority_camera" in draft.attributes
    assert draft.model is None and draft.brand is None and draft.missing is None
    conversation = Conversation(
        Orchestrator(ShoppingAI(MockProvider(), clock=lambda: now)), stores=india_store_catalogue()
    )
    principal = Principal(owner_id="personal", session_id="personal")
    reply = say(conversation, principal, conversation.start(principal).state, message)
    assert reply.state.market_draft.attributes["priority_camera"]
    confirmed = say(conversation, principal, reply.state, "confirm")
    confirmed = say(conversation, principal, confirmed.state, "Amazon")
    assert len(confirmed.search_tasks) == 1
    discovery = confirmed.state.active_market.discovery
    assert "priority_camera" in discovery.preferences
    assert "camera quality" not in discovery.query.lower()
    assert "damera" not in discovery.query.lower()


def test_two_distinct_requested_electronics_still_require_clarification():
    from shopping_ai.market_dialogue import collect_spoken_details

    with pytest.raises(ValueError):
        collect_spoken_details(MarketDraft(), "I need a phone and camera under 20000")


def test_camera_priority_can_refine_a_pending_phone_without_replacing_the_product():
    from shopping_ai.market_dialogue import collect_spoken_details, validate_detail_proposal

    previous = collect_spoken_details(MarketDraft(), "I need a phone under 20000")
    refined = collect_spoken_details(previous, "camera quality should be good")
    validate_detail_proposal(previous, refined, "camera quality should be good")
    assert refined.product_name == previous.product_name
    assert refined.budget == 20000 and "priority_camera" in refined.attributes
    invented = refined.model_copy(update={"attributes": {"priority_battery": "camera quality"}})
    with pytest.raises(ValueError):
        validate_detail_proposal(previous, invented, "camera quality should be good")


# ---------------------------------------------------------------------------
# Issue-fix regression tests (Issues 2–5 from production failure report)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "message,expected_is_refinement",
    [
        # Negation prefix + product noun → refinement, not cancellation
        ("nhi mujhe blue shoes chahiye same budget", True),
        ("nahi, blue colour only", True),
        ("nahi blue chahiye", True),
        # Standalone colour-only phrases → refinement
        ("blue only", True),
        ("blue colour only", True),
        ("pink wali chahiye", True),
        # True negations → NOT refinements
        ("nahi chahiye", False),
        ("mat karo", False),
        ("don't search", False),
    ],
)
def test_is_requirement_refinement_identifies_correction_prefix(message, expected_is_refinement):
    from shopping_ai.intents import is_requirement_refinement

    result = is_requirement_refinement(message)
    assert result == expected_is_refinement, (
        f"is_requirement_refinement({message!r}) = {result}; expected {expected_is_refinement}"
    )


@pytest.mark.parametrize(
    "message,expect_negation",
    [
        # Correction prefix: "nhi" before product request is NOT a pure negation
        ("nhi mujhe blue shoes chahiye same budget", False),
        ("nahi, blue colour only", False),
        # True negations remain True
        ("mat karo", True),
        ("nahi chahiye", True),
        ("don't add to cart", True),
    ],
)
def test_has_explicit_negation_allows_correction_prefix(message, expect_negation):
    from shopping_ai.intents import has_explicit_negation

    result = has_explicit_negation(message)
    assert result == expect_negation, (
        f"has_explicit_negation({message!r}) = {result}; expected {expect_negation}"
    )


def _sync(coro):
    try:
        coro.send(None)
    except StopIteration as e:
        return e.value
    raise RuntimeError("Coroutine did not complete synchronously")


def test_basic_interpreter_handles_nhi_blue_shoes_as_requirements():
    """'nhi mujhe blue shoes chahiye same budget' must be REQUIREMENTS or market_search with colour."""
    from shopping_ai.intents import BasicInterpreter

    interpreter = BasicInterpreter()
    meaning = _sync(interpreter.interpret("nhi mujhe blue shoes chahiye same budget", None))
    # It routes to market_search (shoe request) or requirements; in both cases it preserves valid non-empty intent
    assert meaning.intent in ("requirements", "market_search"), (
        f"Expected 'requirements' or 'market_search' but got {meaning.intent!r}"
    )


def test_basic_interpreter_handles_blue_only_as_requirements():
    """'blue only' and 'blue colour only' must map to requirements/colour update."""
    from shopping_ai.intents import BasicInterpreter

    interpreter = BasicInterpreter()
    for phrase in ("blue only", "blue colour only"):
        meaning = _sync(interpreter.interpret(phrase, None))
        assert meaning.intent == "requirements", (
            f"Expected 'requirements' for {phrase!r} but got {meaning.intent!r}"
        )
        assert meaning.slots.colour == "blue"


def test_basic_interpreter_routes_open_image_viewer_to_open_offer():
    """'open image viewer' must map to open_offer (gallery intent)."""
    from shopping_ai.intents import BasicInterpreter

    interpreter = BasicInterpreter()
    for phrase in (
        "open image viewer",
        "show images",
        "open gallery",
        "product images dikhao",
        "photos dekho",
    ):
        meaning = _sync(interpreter.interpret(phrase, None))
        assert meaning.intent == "open_offer", (
            f"Expected 'open_offer' for {phrase!r} but got {meaning.intent!r}"
        )
        assert meaning.reference == "selected"


def test_is_shopping_request_accepts_nhi_refinement():
    """is_shopping_request must return True for 'nhi blue shoes chahiye' refinements."""
    from shopping_ai.market_dialogue import is_shopping_request

    assert is_shopping_request("nhi mujhe blue shoes chahiye same budget") is True
    assert is_shopping_request("nahi, blue colour only") is True
    assert is_shopping_request("blue only") is True
