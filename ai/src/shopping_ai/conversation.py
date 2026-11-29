"""Provider-neutral dialogue checkpoints; no session registry, API or voice client.

Persist returned state with owner checks and compare-and-swap before delivering
its action. The default interpreter is a deliberately limited offline fallback.
"""

import asyncio
import logging
import re
from typing import Annotated, Literal, Self
from uuid import uuid4
from urllib.parse import urlsplit

from pydantic import Field, model_validator

from shopping_ai.brain import BrainOrchestrator, BrainState, validate_model_output
from shopping_ai.browser import BrowserAction, BrowserResult, BrowserTarget
from shopping_ai.comparison import ComparisonError, ComparisonResult, compare_products
from shopping_ai.context import product_facts
from shopping_ai.intents import (
    BasicInterpreter,
    Interpreter,
    Meaning,
    Requirements,
    SlotName,
    SocialReply,
    explicit_mutation_request,
    explicit_open_request,
    explicit_refresh_request,
    requirements_supported,
    social_fallback,
    social_kind,
    unsupported_compound_request,
)
from shopping_ai.market import (
    DiscoveryRequest,
    MarketResult,
    MarketSearch,
    ProductIdentity,
    SearchReceipt,
    SearchTask,
    Store,
    accept_search_receipt,
    expire_search,
    plan_search,
    rank_offers,
    update_budget,
)
from shopping_ai.market_answers import MarketAnswer, answer_market
from shopping_ai.market_dialogue import (
    DetailInterpreter,
    MarketDraft,
    OfflineDetailInterpreter,
    collect_general_details,
    explicit_store_comparison_request,
    explicit_market_research_request,
    is_shopping_request,
    lehenga_audience_prompt,
    needs_lehenga_audience,
    product_kind,
    selected_store_id,
    selected_store_ids,
    site_selection_prompt,
    validate_detail_proposal,
)
from shopping_ai.models import (
    AIRequest,
    Contract,
    Fact,
    Identifier,
    Message,
    MutationAuthorization,
    ProductSnapshot,
)
from shopping_ai.navigation import (
    NavigationReceipt,
    OfferNavigation,
    OfferPageVerification,
    propose_navigation,
    verify_navigation,
)
from shopping_ai.orchestrator import Orchestrator, Principal, RunState
from shopping_ai.providers.base import ProviderError


logger = logging.getLogger(__name__)

_SAFE_PROVIDER_DIAGNOSTIC_CODES = frozenset(
    {
        "INTENT_CAPACITY",
        "CHAT_CAPACITY",
        "CHAT_CONTEXT_LIMIT",
        "CHAT_NOT_INSTALLED",
        "CHAT_PROVIDER_CLOSED",
        "MODEL_RATE_LIMIT",
        "MODEL_AUTH_ERROR",
        "MODEL_PROVIDER_INCOMPATIBLE",
        "MODEL_PROVIDER_FAILURE",
        "MODEL_API_ERROR",
        "MODEL_RESPONSE_TOO_LARGE",
        "MODEL_INVALID_JSON",
        "MODEL_OUTPUT_TRUNCATED",
        "MODEL_INCOMPLETE_RESPONSE",
        "MODEL_UNEXPECTED_RESPONSE",
        "MODEL_INVALID_OUTPUT",
        "MODEL_SCHEMA_REJECTION",
        "BRAIN_SCHEMA_REJECTION",
        "MODEL_TIMEOUT",
        "MODEL_CONNECTION_ERROR",
    }
)


class ConversationContext(Contract):
    products: tuple[ProductSnapshot, ...] | None = Field(default=None, max_length=10)
    target: BrowserTarget | None = None
    available_tools: tuple[
        Literal["read_product", "read_cart", "select_variant", "add_to_cart"], ...
    ] = ("read_product",)
    authorization: MutationAuthorization | None = None

    @model_validator(mode="after")
    def distinct_products_and_tools(self) -> Self:
        if self.products and len({p.product_id for p in self.products}) != len(self.products):
            raise ValueError("Product references must be distinct")
        if len(self.available_tools) != len(set(self.available_tools)):
            raise ValueError("Tools must be distinct")
        return self


class ComparisonSource(Contract):
    """Untrusted observed lookup seed, never a verified offer or user preference."""
    url: Annotated[str, Field(min_length=1, max_length=3000)]
    title: Annotated[str, Field(min_length=1, max_length=500)]
    document_id: Identifier
    destination: Literal["amazon_in", "myntra"]
    attributes: dict[Literal["colour", "size"], Annotated[str, Field(min_length=1, max_length=80)]] = Field(default_factory=dict, max_length=2)

    @model_validator(mode="after")
    def supported_source(self) -> Self:
        url = urlsplit(self.url)
        if url.scheme != "https" or url.username or url.password or url.port or url.fragment:
            raise ValueError("Invalid comparison source")
        amazon = url.hostname in {"amazon.in", "www.amazon.in"} and re.search(r"/(?:dp|gp/product)/[A-Z0-9]{10}(?:/|$)", url.path, re.I)
        myntra = url.hostname in {"myntra.com", "www.myntra.com"} and re.search(r"/\d{5,}/buy/?$", url.path)
        if not (amazon or myntra) or (amazon and self.destination == "amazon_in") or (myntra and self.destination == "myntra"):
            raise ValueError("Comparison requires a different supported destination")
        if not self.title.strip() or any(ord(char) < 32 for char in self.title):
            raise ValueError("Invalid observed title")
        return self


class ConversationTurn(ConversationContext):
    request_id: Identifier
    message: Annotated[str, Field(min_length=1, max_length=2000)]
    comparison_source: ComparisonSource | None = None

    @model_validator(mode="after")
    def nonempty_message(self) -> Self:
        if not self.message.strip():
            raise ValueError("Empty user turn")
        return self


class ConversationState(Contract):
    conversation_id: Identifier
    principal: Principal
    version: Annotated[int, Field(strict=True, ge=0)] = 0
    language: Literal["en", "hi-Latn"] = "hi-Latn"
    currency: Annotated[str, Field(pattern=r"^[A-Z]{3}$")] = "INR"
    requirements: Requirements = Field(default_factory=Requirements)
    slot_sources: dict[str, Identifier] = Field(default_factory=dict, max_length=7)
    awaiting: SlotName | None = None
    products: tuple[ProductSnapshot, ...] = Field(default_factory=tuple, max_length=10)
    selected_id: Identifier | None = None
    previous_id: Identifier | None = None
    history: tuple[Message, ...] = Field(default_factory=tuple, max_length=12)
    recent_request_ids: tuple[Identifier, ...] = Field(default_factory=tuple, max_length=50)
    active_run: RunState | None = None
    active_market: MarketSearch | None = None
    market_draft: MarketDraft | None = None
    pending_navigation: OfferNavigation | None = None
    market_display_ids: tuple[Identifier, ...] = Field(default_factory=tuple, max_length=640)
    brain: BrainState = Field(default_factory=BrainState)
    comparison_source: ComparisonSource | None = None

    @model_validator(mode="after")
    def coherent_context(self) -> Self:
        ids = [p.product_id for p in self.products]
        if len(ids) != len(set(ids)):
            raise ValueError("Products must have stable distinct references")
        if any(ref is not None and ref not in ids for ref in (self.selected_id, self.previous_id)):
            raise ValueError("Selected and previous products must exist in context")
        if self.active_run and self.active_run.principal != self.principal:
            raise ValueError("Active run belongs to another principal")
        if self.pending_navigation and (
            (self.pending_navigation.owner_id, self.pending_navigation.session_id)
            != (self.principal.owner_id, self.principal.session_id)
            or self.active_market is None
            or self.pending_navigation.search_id != self.active_market.search_id
            or not any(
                offer == self.pending_navigation.offer
                for receipt in self.active_market.receipts
                for offer in receipt.offers
            )
        ):
            raise ValueError("Navigation must belong to this principal and market search")
        if self.active_market and (
            (self.active_market.owner_id, self.active_market.session_id)
            != (self.principal.owner_id, self.principal.session_id)
            or self.active_market.currency != self.currency
        ):
            raise ValueError("Market search must belong to this principal and currency")
        return self


class ConversationReply(Contract):
    state: ConversationState
    status: Literal[
        "chat",
        "needs_input",
        "ready_for_search",
        "ready_to_navigate",
        "awaiting_browser",
        "working",
        "complete",
        "paused",
        "cancelled",
        "error",
    ]
    message: Annotated[str, Field(min_length=1, max_length=8000)]
    speech_text: Annotated[str, Field(min_length=1, max_length=8000)]
    action: BrowserAction | None = None
    navigation: OfferNavigation | None = None
    facts: tuple[Fact, ...] = Field(default_factory=tuple, max_length=10)
    comparison: ComparisonResult | None = None
    search_tasks: tuple[SearchTask, ...] = Field(default_factory=tuple, max_length=32)
    market_result: MarketResult | None = None
    market_answer: MarketAnswer | None = None
    offer_verification: OfferPageVerification | None = None

    @model_validator(mode="after")
    def action_binding(self) -> Self:
        if (self.status == "ready_to_navigate") != (self.navigation is not None):
            raise ValueError("Navigation reply requires its pending proposal")
        if self.navigation and (
            self.state.pending_navigation != self.navigation or self.action or self.search_tasks
        ):
            raise ValueError("Navigation cannot dispatch other browser work")
        market = self.state.active_market
        if self.offer_verification:
            report = self.offer_verification
            if (
                market is None
                or report.proposal.search_id != market.search_id
                or (report.proposal.owner_id, report.proposal.session_id)
                != (self.state.principal.owner_id, self.state.principal.session_id)
                or report.product not in self.state.products
                or report.product.product_id != self.state.selected_id
                or self.state.pending_navigation is not None
                or self.status != "complete"
            ):
                raise ValueError(
                    "Offer verification must match this owned search and selected page"
                )
        if self.search_tasks and (
            self.status != "ready_for_search"
            or market is None
            or self.search_tasks != market.tasks
            or market.receipts
        ):
            raise ValueError("Search tasks must be the new owned market plan")
        if self.market_result and (
            market is None or self.market_result.search_id != market.search_id
        ):
            raise ValueError("Market result must belong to the active search")
        if self.market_answer:
            if market is None or self.market_answer.search_id != market.search_id:
                raise ValueError("Market answer must belong to this search")
            observed = {
                offer.offer_id: offer for receipt in market.receipts for offer in receipt.offers
            }
            if any(
                observed.get(offer.offer_id) != offer for offer in self.market_answer.source_offers
            ):
                raise ValueError("Market answer must reference this search's exact observations")
        if self.action and self.search_tasks:
            raise ValueError("Cannot dispatch cart and search work together")
        if self.comparison:
            ids = {p.product_id for p in self.state.products}
            snapshots = {p.snapshot_id for p in self.state.products}
            refs = (
                fact.snapshot_id
                for row in self.comparison.rows
                for fact in (row.left, row.right)
                if fact
            )
            if (
                self.status not in {"chat", "complete"}
                or not {self.comparison.left_product_id, self.comparison.right_product_id} <= ids
                or any(ref not in snapshots for ref in refs)
            ):
                raise ValueError("Comparison must refer to this conversation's evidence")
        if self.facts:
            snapshots = {p.snapshot_id for p in self.state.products}
            if self.status not in {"chat", "complete"} or any(
                f.snapshot_id not in snapshots for f in self.facts
            ):
                raise ValueError("Answer facts must belong to conversation product evidence")
        if (self.status == "awaiting_browser") != (self.action is not None):
            raise ValueError("Awaiting-browser reply requires exactly one pending action")
        if self.action is not None:
            run = self.state.active_run
            if self.status != "awaiting_browser" or run is None or run.pending != self.action:
                raise ValueError("Reply action must be the active run's pending action")
        return self


class ConversationError(ValueError):
    pass


class Conversation:
    def __init__(
        self,
        orchestrator: Orchestrator,
        interpreter: Interpreter | None = None,
        *,
        stores: tuple[Store, ...] = (),
        detail_interpreter: DetailInterpreter | None = None,
    ):
        self.orchestrator = orchestrator
        self.interpreter = interpreter or BasicInterpreter()
        self.detail_interpreter = detail_interpreter or OfflineDetailInterpreter()
        self.brain_reasoner = (
            self.interpreter
            if (
                getattr(self.interpreter, "brain_reasoning_enabled", False)
                and callable(getattr(self.interpreter, "plan_brain", None))
            )
            else None
        )
        self.brain = BrainOrchestrator(reasoning_available=self.brain_reasoner is not None)
        self._intent_capacity = asyncio.Semaphore(orchestrator.ai.config.max_concurrent_calls)
        self._detail_capacity = asyncio.Semaphore(orchestrator.ai.config.max_concurrent_calls)
        self._brain_capacity = asyncio.Semaphore(orchestrator.ai.config.max_concurrent_calls)
        self._active_loop = None
        self.stores = tuple(Store.model_validate(store.model_dump()) for store in stores)
        if self.stores and (
            not 2 <= len(self.stores) <= 32
            or len({store.store_id for store in self.stores}) != len(self.stores)
            or len({store.origin for store in self.stores}) != len(self.stores)
        ):
            raise ValueError("Configure 2-32 distinct supported stores")

    @property
    def intent_capacity(self) -> asyncio.Semaphore:
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return self._intent_capacity
        if self._active_loop is not loop:
            self._active_loop = loop
            self._intent_capacity = asyncio.Semaphore(self.orchestrator.ai.config.max_concurrent_calls)
            self._detail_capacity = asyncio.Semaphore(self.orchestrator.ai.config.max_concurrent_calls)
            self._brain_capacity = asyncio.Semaphore(self.orchestrator.ai.config.max_concurrent_calls)
        return self._intent_capacity

    @property
    def detail_capacity(self) -> asyncio.Semaphore:
        _ = self.intent_capacity
        return self._detail_capacity

    @property
    def brain_capacity(self) -> asyncio.Semaphore:
        _ = self.intent_capacity
        return self._brain_capacity

    @staticmethod
    def _check(state: ConversationState, principal: Principal, version: int) -> ConversationState:
        state = ConversationState.model_validate(state.model_dump(warnings=False))
        if state.principal != principal:
            raise ConversationError("CONVERSATION_ACCESS_DENIED")
        if state.version != version:
            raise ConversationError("STALE_CONVERSATION_VERSION")
        return state

    @staticmethod
    def _text(state: ConversationState, en: str, hi: str) -> str:
        return en if state.language == "en" else hi

    @staticmethod
    def _retain_market_draft_requirements(
        state: ConversationState, draft: MarketDraft
    ) -> ConversationState:
        """Promote only literal, validated discovery facts into public state.

        ``MarketDraft`` remains the source for brand/material and the exact
        user query. This small projection prevents the public runtime and
        durable Brain from losing a clear category, budget, colour, or size
        merely because the local market parser handled the first turn.
        """
        values = state.requirements.model_dump()
        if values["category"] is None and draft.product_kind:
            values["category"] = draft.product_kind
        # A draft change is accepted only after literal-source validation in
        # ``validate_detail_proposal``. It is therefore the authoritative
        # user correction for these public constraints.
        if draft.budget is not None:
            values["budget"] = draft.budget
        if draft.attributes.get("colour"):
            values["colour"] = draft.attributes["colour"]
        if draft.attributes.get("size"):
            values["size"] = draft.attributes["size"]
        if values == state.requirements.model_dump():
            return state
        return ConversationState.model_validate(
            state.model_dump() | {"requirements": values}
        )

    def _reply(
        self,
        state: ConversationState,
        status: str,
        text: str,
        *,
        action: BrowserAction | None = None,
        navigation: OfferNavigation | None = None,
        facts: tuple[Fact, ...] = (),
        comparison: ComparisonResult | None = None,
        search_tasks: tuple[SearchTask, ...] = (),
        market_result: MarketResult | None = None,
        market_answer: MarketAnswer | None = None,
        offer_verification: OfferPageVerification | None = None,
        **updates,
    ) -> ConversationReply:
        if market_result is not None:
            updates["market_display_ids"] = tuple(
                item.offer.offer_id for item in market_result.ranked
            )
        if market_answer is not None and market_answer.source_offers:
            updates["market_display_ids"] = tuple(
                offer.offer_id for offer in market_answer.source_offers
            )
        speech = (
            market_answer.speech_text
            if market_answer is not None
            else market_result.speech_text
            if market_result is not None
            else comparison.speech(state.language)
            if comparison is not None
            else text
        )
        draft = updates.get("market_draft", state.market_draft)
        if draft is not None and speech == text:
            prompt = draft.prompt(state.language)
            if text.endswith(prompt):
                speech = text[: -len(prompt)] + draft.spoken_prompt(state.language)
        history = (*state.history, Message(role="assistant", text=text[:2000]))[-12:]
        candidate = ConversationState.model_validate(state.model_dump() | updates)
        brain = self.brain.observe(candidate, reply_status=status)
        next_state = ConversationState.model_validate(
            candidate.model_dump()
            | {"brain": brain, "version": state.version + 1, "history": history}
        )
        return ConversationReply(
            state=next_state,
            status=status,
            message=text,
            speech_text=speech,
            action=action,
            navigation=navigation,
            facts=facts,
            comparison=comparison,
            search_tasks=search_tasks,
            market_result=market_result,
            market_answer=market_answer,
            offer_verification=offer_verification,
        )

    def start(
        self,
        principal: Principal,
        *,
        language: Literal["en", "hi-Latn"] = "hi-Latn",
        currency: str = "INR",
    ) -> ConversationReply:
        state = ConversationState(
            principal=principal, conversation_id=uuid4().hex, language=language, currency=currency
        )
        return self._reply(
            state,
            "chat",
            self._text(
                state,
                "Hello! What would you like to shop for today?",
                "Namaste! Aaj kya shopping karni hai?",
            ),
        )

    def begin_market_search(
        self,
        state: ConversationState,
        principal: Principal,
        *,
        identity: ProductIdentity | None,
        delivery_context: str,
        stores: tuple[Store, ...],
        expected_version: int,
        discovery: DiscoveryRequest | None = None,
        category=None,
        max_total=None,
        use_saved_budget=True,
        # This direct API is also used by legacy/low-level callers that pass a
        # trusted multi-store tuple.  Product dialogue passes one of the two
        # explicit browser-consent scopes below; do not mislabel a multi-store
        # checkpoint as selected-store merely because the optional argument was
        # omitted.
        research_scope: Literal["legacy", "selected_store", "cross_store_comparison"] = "legacy",
    ) -> ConversationReply:
        """Start only after the caller has clarified and confirmed exact identity.

        Store configurations come from the trusted adapter, not a user/model URL.
        Persist the returned checkpoint with CAS before dispatching search_tasks.
        """
        state = self._check(state, principal, expected_version)
        state = self._settle_expired_market(state)
        if state.pending_navigation is not None:
            raise ConversationError("ACTIVE_NAVIGATION")
        run = state.active_run
        if run and (run.pending or run.recovery_required or run.status in {"ready", "paused"}):
            raise ConversationError("ACTIVE_BROWSER_TASK")
        if state.active_market and len(state.active_market.receipts) < len(
            state.active_market.tasks
        ):
            raise ConversationError("ACTIVE_MARKET_SEARCH")
        market = plan_search(
            search_id=uuid4().hex,
            owner_id=principal.owner_id,
            session_id=principal.session_id,
            identity=identity,
            currency=state.currency,
            delivery_context=delivery_context,
            stores=stores,
            now=self.orchestrator.ai.clock(),
            timeout_seconds=self.orchestrator.ai.config.search_timeout_seconds,
            max_total=state.requirements.budget
            if use_saved_budget and max_total is None
            else max_total,
            discovery=discovery,
            category=category,
            research_scope=research_scope,
        )
        return self._reply(
            state,
            "ready_for_search",
            self._text(
                state,
                f"I will check {len(market.tasks)} relevant "
                f"{'store' if len(market.tasks) == 1 else 'stores'} "
                + (
                    "for matching options. No exact product is selected yet."
                    if discovery
                    else "for this exact product and variant."
                ),
                f"अब {len(market.tasks)} relevant "
                f"{'store' if len(market.tasks) == 1 else 'stores'} पर "
                + ("आपकी पसंद के options देखूँगा।" if discovery else "इसी model और variant के लिए देखूँगा।"),
            ),
            active_market=market,
            market_draft=None,
            market_display_ids=(),
            awaiting=None,
            search_tasks=market.tasks,
        )

    def accept_market_receipt(
        self,
        state: ConversationState,
        principal: Principal,
        receipt: SearchReceipt,
        *,
        expected_version: int,
    ) -> ConversationReply:
        state = self._check(state, principal, expected_version)
        if state.active_market is None:
            raise ConversationError("NO_ACTIVE_MARKET_SEARCH")
        market = accept_search_receipt(
            state.active_market,
            receipt,
            owner_id=principal.owner_id,
            session_id=principal.session_id,
            expected_version=state.active_market.version,
            now=self.orchestrator.ai.clock(),
        )
        result = rank_offers(
            market,
            now=self.orchestrator.ai.clock(),
            config=self.orchestrator.ai.config,
            language=state.language,
        )
        return self._reply(
            state,
            "working" if result.status == "searching" else "complete",
            result.message,
            active_market=market,
            market_result=result,
        )

    def expire_market_search(
        self,
        state: ConversationState,
        principal: Principal,
        *,
        expected_version: int,
    ) -> ConversationReply:
        state = self._check(state, principal, expected_version)
        if state.active_market is None:
            raise ConversationError("NO_ACTIVE_MARKET_SEARCH")
        market = expire_search(
            state.active_market,
            owner_id=principal.owner_id,
            session_id=principal.session_id,
            expected_version=state.active_market.version,
            now=self.orchestrator.ai.clock(),
        )
        result = rank_offers(
            market,
            now=self.orchestrator.ai.clock(),
            config=self.orchestrator.ai.config,
            language=state.language,
        )
        return self._reply(
            state,
            "complete",
            result.message,
            active_market=market,
            market_result=result,
        )

    def _settle_expired_market(self, state: ConversationState) -> ConversationState:
        if (
            state.pending_navigation is not None
            and self.orchestrator.ai.clock() >= state.pending_navigation.expires_at
        ):
            state = ConversationState.model_validate(
                state.model_dump() | {"pending_navigation": None}
            )
        market = state.active_market
        if (
            market is not None
            and len(market.receipts) < len(market.tasks)
            and self.orchestrator.ai.clock() >= market.deadline_at
        ):
            market = expire_search(
                market,
                owner_id=state.principal.owner_id,
                session_id=state.principal.session_id,
                expected_version=market.version,
                now=self.orchestrator.ai.clock(),
            )
            return ConversationState.model_validate(state.model_dump() | {"active_market": market})
        return state

    async def _interpret(self, message: str, awaiting: SlotName | None) -> Meaning:
        config = self.orchestrator.ai.config
        if self.stores and is_shopping_request(message):
            # Literal shopping constraints are validated locally before any
            # optional hosted interpretation.  A provider format/outage error
            # must not erase an explicit INR ceiling, colour, or category.
            # Chat reasoning remains available to the bounded Brain path.
            known = await BasicInterpreter().interpret(message, awaiting)
            return Meaning.model_validate(
                known.model_dump(warnings=False) | {"intent": "market_search"}
            )
        if social_kind(message) and hasattr(self.interpreter, "converse"):
            return Meaning(intent="greeting")
        sem = self.intent_capacity
        try:
            async with asyncio.timeout(config.capacity_wait_seconds):
                await sem.acquire()
        except TimeoutError:
            raise ProviderError("INTENT_CAPACITY", retryable=True) from None
        try:
            async with asyncio.timeout(config.timeout_seconds):
                raw = await self.interpreter.interpret(message, awaiting)
            meaning = Meaning.model_validate(raw.model_dump(warnings=False))
            return (
                Meaning(intent="market_search")
                if self.stores and is_shopping_request(message)
                else meaning
            )
        finally:
            sem.release()

    async def respond(
        self,
        state: ConversationState,
        principal: Principal,
        turn: ConversationTurn,
        *,
        expected_version: int,
    ) -> ConversationReply:
        reply = await self._respond(state, principal, turn, expected_version=expected_version)
        return await self._refine_brain(reply)

    async def _refine_brain(self, reply: ConversationReply) -> ConversationReply:
        if self.brain_reasoner is None or reply.status == "cancelled":
            return reply
        capabilities = (
            ("market_research", "verified_ranking") if self.stores else ("verified_ranking",)
        )
        context = self.brain.model_input(reply.state, capabilities=capabilities)
        may_clarify = reply.status == "needs_input" and bool(context.clarification_targets)
        if context.cancelled or not (context.research_authorized or may_clarify):
            return reply
        proposal = None
        brain_sem = self.brain_capacity
        try:
            async with asyncio.timeout(self.orchestrator.ai.config.capacity_wait_seconds):
                await brain_sem.acquire()
            try:
                async with asyncio.timeout(self.orchestrator.ai.config.timeout_seconds):
                    proposal = validate_model_output(await self.brain_reasoner.plan_brain(context))
            finally:
                brain_sem.release()
            brain = self.brain.apply_model_output(reply.state.brain, context, proposal)
        except (ProviderError, TimeoutError, ValueError):
            brain = self.brain.model_failure(reply.state.brain)
        updates = {"brain": brain}
        if (
            proposal is not None
            and proposal.next_action == "clarify"
            and brain.suggested_clarification
        ):
            # The durable assistant history must mirror what the extension will
            # display and speak; otherwise the next model turn would see a
            # stale deterministic question and could repeat it.
            updates["history"] = (
                *reply.state.history[:-1],
                Message(role="assistant", text=brain.suggested_clarification),
            )
        state = ConversationState.model_validate(reply.state.model_dump() | updates)
        output = {"state": state}
        if (
            proposal is not None
            and proposal.next_action == "clarify"
            and brain.suggested_clarification
        ):
            output |= {
                "message": brain.suggested_clarification,
                "speech_text": brain.suggested_clarification,
            }
        return ConversationReply.model_validate(reply.model_dump() | output)

    async def _respond(
        self,
        state: ConversationState,
        principal: Principal,
        turn: ConversationTurn,
        *,
        expected_version: int,
    ) -> ConversationReply:
        state = self._check(state, principal, expected_version)
        turn = ConversationTurn.model_validate(turn.model_dump(warnings=False))
        if turn.request_id in state.recent_request_ids:
            raise ConversationError("DUPLICATE_TURN")
        state = ConversationState.model_validate(
            state.model_dump()
            | {
                "recent_request_ids": (*state.recent_request_ids, turn.request_id)[-50:],
                "history": (*state.history, Message(role="user", text=turn.message))[-12:],
            }
        )
        if turn.message.strip().casefold() in {"stop", "cancel", "ruko", "band karo"}:
            run = state.active_run
            if run and run.status not in {"succeeded", "failed", "cancelled"}:
                run = self.orchestrator.cancel(run, principal, expected_version=run.version)
            return self._reply(
                state,
                "cancelled",
                self._text(
                    state,
                    "Stopped. Any in-flight action still needs reconciliation.",
                    "Rok diya. Agar action pehle chal chuka hai toh uska result check karna hoga.",
                ),
                active_run=run,
                active_market=None,
                market_draft=None,
                pending_navigation=None,
                market_display_ids=(),
            )
        state = self._settle_expired_market(state)
        busy = state.active_run is not None and (
            state.active_run.pending is not None
            or state.active_run.recovery_required
            or state.active_run.status in {"ready", "paused"}
        )
        busy = busy or state.pending_navigation is not None
        busy = busy or (
            state.active_market is not None
            and len(state.active_market.receipts) < len(state.active_market.tasks)
        )
        if turn.comparison_source is not None:
            source = turn.comparison_source
            if busy:
                return self._reply(state, "needs_input", "Finish or cancel the current work before preparing a comparison.")
            if turn.target is None or not turn.target.visible or turn.target.document_id != source.document_id:
                raise ConversationError("COMPARISON_SOURCE_STALE")
            stores = tuple(store for store in self.stores if store.store_id == source.destination)
            if len(stores) != 1:
                return self._reply(state, "needs_input", "That comparison destination is not configured.")
            budget = state.requirements.budget
            if budget is None or state.brain.memory.confirmed.budget != budget:
                return self._reply(state, "needs_input", "Confirm a budget before preparing another store search.")
            # No model receives page text as an instruction. This proposes only
            # a title-based lookup; existing consent/receipts still own execution.
            state = ConversationState.model_validate(state.model_dump() | {
                "comparison_source": source, "market_draft": None, "awaiting": None,
            })
            query = source.title
            for value in source.attributes.values():
                if value.casefold() not in query.casefold():
                    query += " " + value
            if len(query) > 500:
                return self._reply(state, "needs_input", "The observed identity is too long for a bounded lookup. Please provide a concise model identifier.")
            # Retain the user's known category. A destination adapter may not
            # support it (e.g. fashion-only Myntra for a laptop); fail clearly.
            category = MarketDraft(product_kind=product_kind(state.requirements.category or "")).category or "other"
            if stores[0].categories and category not in stores[0].categories:
                return self._reply(state, "needs_input", "That destination does not support the known product category in this integration.")
            result = self.begin_market_search(
                state, principal, identity=None,
                discovery=DiscoveryRequest(query=query, category=category, preferences=source.attributes),
                max_total=budget, use_saved_budget=False,
                delivery_context="delivery not specified", stores=stores,
                research_scope="selected_store", expected_version=state.version,
            )
            text = "Review approval for the selected destination. I will look up the observed product title; returned listings are unverified candidates, not confirmed exact matches."
            return ConversationReply.model_validate(result.model_dump() | {
                "message": text, "speech_text": text,
                "state": result.state.model_dump() | {"history": (*result.state.history[:-1], Message(role="assistant", text=text))},
            })
        if unsupported_compound_request(turn.message):
            return self._reply(
                state,
                "needs_input",
                self._text(
                    state,
                    "Please give one task at a time: search/compare, open an offer, "
                    "select a variant, or add to cart. The combined request needs clarification.",
                    "Ek baar mein ek task batao: search/compare, offer kholo, variant select "
                    "karo, ya cart mein add karo. Combined request clear karni hogi.",
                ),
            )
        if not busy and state.active_market and state.active_market.discovery:
            text = turn.message.strip().rstrip(".!?।")
            refine = re.fullmatch(r"(?:refine search|change preferences)\s+(.+)", text, re.I)
            # A short page-context refinement (for example "women only") is
            # not a new product request and must not be sent through the
            # generic intent interpreter.  It creates no browser work: the
            # person must explicitly request a refreshed, consent-scoped
            # search after reviewing the retained constraints.
            contextual_refinement = bool(
                re.fullmatch(
                    r"(?:women|woman|ladies|lady|adult|girls?|kids?|children|"
                    r"black|white|blue|red|green|grey|gray|brown|beige|pink|"
                    r"leather|cotton|fabric)(?:\s+only)?",
                    text,
                    re.I,
                )
            )
            contextual_addition = bool(re.fullmatch(r"(?:also|and)\s+.+", text, re.I))
            camera_focus = (
                re.fullmatch(
                    r"(?:mainly |mostly |focus on |zyada |ज़्यादा )?"
                    r"(?:selfies?|photos?|photography|video|सेल्फी|फोटो|वीडियो)"
                    r"(?: quality| zyada| chahiye| ज़्यादा| चाहिए)?",
                    text,
                    re.I,
                )
                if any(
                    key.startswith("priority_camera")
                    for key in state.active_market.discovery.preferences
                )
                else None
            )
            cheaper = re.fullmatch(
                r"(?:something cheaper|show cheaper|cheaper|thoda sasta|sasta|सस्ता)"
                r"(?: dikhao| chahiye| दिखाओ)?",
                text,
                re.I,
            )
            if refine or cheaper or camera_focus or contextual_refinement:
                saved = state.active_market.discovery
                query = saved.query
                for value in sorted(saved.preferences.values(), key=len, reverse=True):
                    query = re.sub(
                        r"(?<!\w)" + re.escape(value) + r"(?!\w)", " ", query, flags=re.I
                    )
                query = " ".join(query.split()) or saved.query
                draft = MarketDraft(
                    mode="discovery",
                    product_kind=product_kind(saved.query) or "other",
                    product_name=query,
                    brand=saved.brand,
                    attributes=dict(saved.preferences),
                    budget=state.active_market.max_total,
                )
                state = state.model_copy(update={"market_draft": draft})
                if cheaper:
                    return self._reply(
                        state,
                        "needs_input",
                        "What maximum budget should I use?"
                        if state.language == "en"
                        else "Maximum budget कितना रखें?",
                        market_draft=draft,
                    )
                if contextual_refinement:
                    try:
                        updated = collect_general_details(draft, text).model_copy(
                            update={
                                # Refinement never reuses an earlier page-read
                                # grant. A new search must be expressly asked
                                # for and receive fresh scoped consent.
                                "selected_store_id": None,
                                "site_research_requested": False,
                                "comparison_store_ids": (),
                                "comparison_requested": False,
                            }
                        )
                    except ValueError:
                        return self._reply(
                            state,
                            "needs_input",
                            self._text(
                                state,
                                "I could not safely apply that refinement. Please say the audience, colour, or material again.",
                                "Ye refinement clear nahi hui. Audience, colour ya material phir se bata dijiye.",
                            ),
                            market_draft=draft,
                        )
                    state = self._retain_market_draft_requirements(state, updated)
                    return self._reply(
                        state,
                        "needs_input",
                        self._text(
                            state,
                            "I kept the current product and budget and updated that preference. The open page was not changed; name a store when you want a fresh, separately approved search.",
                            "Current product aur budget rakhe hain aur preference update kar di hai. Open page change nahi hua; fresh, separately approved search ke liye store ka naam boliye.",
                        ),
                        market_draft=updated,
                    )
                return await self._collect_market_details(state, refine[1] if refine else text)
            if contextual_addition:
                return self._reply(
                    state,
                    "needs_input",
                    self._text(
                        state,
                        "I kept the current product and budget. Do you want to replace this product request, or start a separate search for the additional item?",
                        "Current product aur budget rakhe hain. Additional item ke liye current request replace karni hai ya separate search shuru karni hai?",
                    ),
                )
        if state.market_draft is not None and not busy and social_kind(turn.message) is None:
            # A clear new question, browser command or product check interrupts an obsolete clarification state.
            meaning_probe = await BasicInterpreter().interpret(turn.message, state.awaiting)
            if meaning_probe.intent in {"open_offer", "compare"} or (
                meaning_probe.intent == "product_question" and re.search(r"\?|\b(?:what|is|does|show|tell|check)\b", turn.message, re.I)
            ) or (
                meaning_probe.intent == "market_costs" and (state.selected_id is not None or state.products)
            ):
                state = ConversationState.model_validate(
                    state.model_dump() | {"awaiting": None}
                )
            else:
                return await self._collect_market_details(state, turn.message)
        try:
            meaning = await self._interpret(turn.message, state.awaiting)
        except TimeoutError:
            return self._reply(
                state,
                "error",
                self._text(
                    state,
                    "Understanding the request timed out. Please retry.",
                    "Request samajhne mein timeout hua. Dobara try karo.",
                ),
            )
        except ProviderError as exc:
            # The public reply stays non-sensitive.  Preserve only a strict,
            # structured failure category in backend diagnostics so a future
            # developer investigation can distinguish provider transport from
            # schema failures without logging prompts, response bodies, or keys.
            code = exc.code if exc.code in _SAFE_PROVIDER_DIAGNOSTIC_CODES else "PROVIDER_ERROR"
            category = exc.category or "unknown"
            paths = tuple(
                path
                for path in exc.validation_paths[:8]
                if re.fullmatch(r"[A-Za-z0-9_.\[\]-]{1,120}", path)
            )
            logger.warning(
                "shopping_intent_provider_error code=%s category=%s http_status=%s "
                "retry_after_seconds=%s validation_paths=%s",
                code,
                category,
                exc.http_status,
                exc.retry_after_seconds,
                ",".join(paths) or "none",
            )
            if exc.code == "INTENT_CAPACITY":
                return self._reply(
                    state,
                    "error",
                    self._text(
                        state,
                        "Request understanding is busy. Please retry shortly.",
                        "Abhi requests zyada hain. Thodi der mein dobara try karo.",
                    ),
                )
            return self._reply(
                state,
                "error",
                self._text(
                    state,
                    "The request could not be understood. Please retry.",
                    "Request samajh nahi aayi. Dobara try karo.",
                ),
            )
        if social_kind(turn.message) is not None:
            reply = social_fallback(turn.message, state.language)
            resuming_details = state.market_draft is not None and not busy
            # Identity remains explicit and deterministic. An optional model adds
            # conversational wording only; it cannot produce actions or touch slots.
            converse = getattr(self.interpreter, "converse", None)
            if (
                converse
                and social_kind(turn.message) not in {"identity", "help"}
                and not resuming_details
            ):
                config = self.orchestrator.ai.config
                try:
                    async with asyncio.timeout(min(12, config.timeout_seconds)):
                        async with self.intent_capacity:
                            result = await converse(
                                turn.message,
                                state.language,
                                tuple(item.text for item in state.history if item.role == "user")[
                                    -4:
                                ],
                            )
                            reply = SocialReply.model_validate(result)
                except (ProviderError, TimeoutError, ValueError):
                    pass
            text = reply.text
            if resuming_details:
                # Keep a single relevant question; a casual thanks must not append
                # a generic model follow-up and then ask the saved question again.
                acknowledgements = {
                    "greeting": ("I'm here.", "जी, मैं यहीं हूँ।"),
                    "wellbeing_question": ("I'm ready to help.", "मैं आपकी मदद के लिए तैयार हूँ।"),
                    "wellbeing_answer": ("Good to hear!", "अच्छा लगा सुनकर!"),
                    "thanks": ("Of course.", "ज़रूर।"),
                }
                ack = acknowledgements.get(social_kind(turn.message))
                if ack:
                    text = ack[0 if state.language == "en" else 1]
                text += " " + state.market_draft.prompt(state.language)
            return self._reply(state, "chat", text)
        if meaning.intent in {"add_to_cart", "select_variant"} and not explicit_mutation_request(
            turn.message, meaning.intent
        ):
            return self._reply(
                state,
                "needs_input",
                self._text(
                    state,
                    "Please explicitly request adding to cart or selecting a variant. "
                    "Questions or negated requests do not authorize a change.",
                    "Cart mein add karne ya variant select karne ka clear request do. "
                    "Sawaal ya mana karne se page change nahi hoga.",
                ),
            )
        if meaning.intent in {"greeting", "help"}:
            return self._reply(
                state,
                "chat",
                self._text(
                    state,
                    "Tell me what you are looking for. We can compare supported stores "
                    "and explain product details together.",
                    "बताइए, क्या ढूँढ रहे हैं? साथ में products और supported stores की तुलना कर सकते हैं।",
                ),
            )
        if busy and meaning.intent not in {
            "product_question",
            "compare",
            "market_coverage",
            "market_exclusions",
            "market_costs",
            "market_savings",
            "market_availability",
        }:
            return self._reply(
                state,
                "paused",
                self._text(
                    state,
                    "A task is active. Ask about products, continue or stop it.",
                    "Task active hai. Product ke sawaal poochho, continue karo ya roko.",
                ),
            )
        if meaning.intent == "unknown":
            return self._reply(
                state,
                "needs_input",
                self._text(
                    state,
                    "Please clarify what to find, explain or change. I have not taken an action.",
                    "Kya dhoondhna, samajhna ya change karna hai? Abhi koi action nahi kiya.",
                ),
            )
        if not requirements_supported(meaning.slots, turn.message, state.awaiting):
            return self._reply(
                state,
                "needs_input",
                self._text(
                    state,
                    "Please state the product preferences and budget explicitly. "
                    "I could not verify the interpreted requirements from your message.",
                    "Product preferences aur budget clearly batao. Message se interpreted "
                    "requirements verify nahi hue.",
                ),
            )
        patch = meaning.slots.model_dump(exclude_none=True)
        identity_changed = False
        if state.active_market is not None and state.active_market.identity is not None:
            attributes = state.active_market.identity.attributes
            for key in ("category", "colour", "size"):
                if key not in patch:
                    continue
                aliases = {"colour", "color"} if key == "colour" else {key}
                observed = [
                    value
                    for label, value in attributes.items()
                    if key != "category" and label.strip().casefold() in aliases
                ]
                previous = getattr(state.requirements, key)
                if not observed and previous is not None:
                    observed = [previous]
                proposed = " ".join(patch[key].casefold().split())
                if not observed or any(
                    " ".join(value.casefold().split()) != proposed for value in observed
                ):
                    identity_changed = True
        if identity_changed and busy:
            return self._reply(
                state,
                "paused",
                self._text(
                    state,
                    "A task is active. Stop or finish it before changing product preferences.",
                    "Task active hai. Preferences badalne se pehle use roko ya complete karo.",
                ),
            )
        sources = state.slot_sources | {key: turn.request_id for key in patch}
        state = ConversationState.model_validate(
            state.model_dump()
            | {
                "requirements": state.requirements.model_dump() | patch,
                "slot_sources": sources,
            }
        )
        if identity_changed and meaning.intent == "select_variant":
            state = ConversationState.model_validate(
                state.model_dump()
                | {"active_market": None, "market_display_ids": (), "market_draft": None}
            )
        elif identity_changed and meaning.intent != "market_search":
            return self._reply(
                state,
                "needs_input",
                self._text(
                    state,
                    "Product preferences changed. Previous offers and product references "
                    "are cleared. "
                    "Start a new cross-store search and confirm the exact product/variant details.",
                    "Preferences badli hain. Purane offers aur product references clear hain. "
                    "Nayi search shuru karke exact product/variant details confirm karo.",
                ),
                active_market=None,
                market_display_ids=(),
                market_draft=None,
                active_run=None,
                products=(),
                selected_id=None,
                previous_id=None,
                awaiting=None,
            )
        if meaning.intent == "requirements" and set(patch) == {"budget"} and state.active_market:
            market = update_budget(
                state.active_market,
                state.requirements.budget,
                owner_id=principal.owner_id,
                session_id=principal.session_id,
                expected_version=state.active_market.version,
            )
            result = rank_offers(
                market,
                now=self.orchestrator.ai.clock(),
                config=self.orchestrator.ai.config,
                language=state.language,
            )
            return self._reply(
                state,
                "complete",
                result.message,
                active_market=market,
                market_result=result,
            )
        if meaning.intent == "requirements":
            for slot, en, hi in [
                ("category", "What product do you need?", "Kaunsa product chahiye?"),
                (
                    "budget",
                    f"What is your budget in {state.currency}?",
                    f"Budget kitna hai ({state.currency})?",
                ),
            ]:
                if getattr(state.requirements, slot) is None:
                    return self._reply(
                        state, "needs_input", self._text(state, en, hi), awaiting=slot
                    )
            # This legacy non-market requirements route has no MarketSearch,
            # work IDs, or durable Brain proposal. Never advertise a research
            # state that the worker cannot safely authorize.
            return self._reply(
                state,
                "needs_input",
                self._text(
                    state,
                    "I noted those details, but do not yet have a supported shopping search to run. Please state the product you want to browse.",
                    "Details note kar liye hain, lekin supported shopping search abhi taiyar nahi hai. Kaunsa product browse karna hai, bata dijiye.",
                ),
                awaiting=None,
            )
        if turn.products is not None:
            ids = {p.product_id for p in turn.products}
            state = ConversationState.model_validate(
                state.model_dump()
                | {
                    "products": turn.products,
                    "selected_id": state.selected_id if state.selected_id in ids else None,
                    "previous_id": state.previous_id if state.previous_id in ids else None,
                }
            )
        if meaning.intent in {
            "market_coverage",
            "market_exclusions",
            "market_costs",
            "market_savings",
            "market_availability",
        }:
            if meaning.intent == "market_costs" and state.active_market is None and (state.selected_id is not None or state.products):
                meaning = Meaning(intent="product_question", reference=meaning.reference)
            else:
                return self._market_question(state, meaning, busy=busy)
        if meaning.intent == "open_offer":
            if not explicit_open_request(turn.message):
                return self._reply(
                    state,
                    "needs_input",
                    self._text(
                        state,
                        "Please explicitly request opening one offer without a purchase/cart task.",
                        "Ek offer kholne ka explicit request do; cart/purchase alag task hai.",
                    ),
                )
            return self._open_offer(state, meaning, turn.target)
        if meaning.intent == "market_refresh":
            market = state.active_market
            if not explicit_refresh_request(turn.message) or market is None or not self.stores:
                return self._reply(
                    state,
                    "needs_input",
                    self._text(
                        state,
                        "Use 'refresh prices' for a saved confirmed search with configured stores. "
                        "To change product or delivery details, start a new cross-store search.",
                        "Saved confirmed search aur configured stores ke liye "
                        "'refresh prices' bolo. Product ya delivery details badalne ke liye "
                        "nayi cross-store search shuru karo.",
                    ),
                )
            return self.begin_market_search(
                state,
                principal,
                identity=market.identity,
                discovery=market.discovery,
                category=market.category,
                max_total=market.max_total,
                use_saved_budget=False,
                delivery_context=market.delivery_context,
                # A refresh must retain its original authorized store scope;
                # it cannot silently widen one-store browsing into a catalogue-wide run.
                stores=tuple(task.store for task in market.tasks),
                research_scope=market.research_scope if market.research_scope in {"selected_store", "cross_store_comparison"} else "selected_store" if len(market.tasks) == 1 else "cross_store_comparison" if 2 <= len(market.tasks) <= 4 else "legacy",
                expected_version=state.version,
            )
        if meaning.intent == "market_search":
            draft = MarketDraft()
            state = ConversationState.model_validate(
                state.model_dump() | {"market_draft": draft, "awaiting": None}
            )
            return await self._collect_market_details(state, turn.message, initial=True)
        if meaning.intent == "compare":
            if state.active_market is not None and meaning.comparison_indices is not None:
                return self._compare_market_offers(state, meaning, busy=busy)
            is_cross_store_comparison = bool(
                re.search(
                    r"\b(sites|stores|websites|website|another|other|across|myntra|flipkart|amazon|ajio|tatacliq|croma)\b",
                    turn.message,
                    re.I,
                )
            )
            if is_cross_store_comparison:
                current_product_title = None
                current_budget = None
                attrs = {}
                if state.selected_id and state.products:
                    sel = next(
                        (p for p in state.products if p.product_id == state.selected_id),
                        state.products[0],
                    )
                    current_product_title = sel.title
                    current_budget = sel.price
                    attrs = dict(sel.specs)
                elif state.active_market is not None:
                    if state.active_market.discovery:
                        current_product_title = state.active_market.discovery.query
                        current_budget = state.active_market.max_total
                        attrs = dict(state.active_market.discovery.preferences)
                    elif state.active_market.identity:
                        current_product_title = (
                            f"{state.active_market.identity.brand} {state.active_market.identity.model}"
                        )
                        current_budget = state.active_market.max_total
                        attrs = dict(state.active_market.identity.attributes)
                elif state.requirements.category:
                    current_product_title = state.requirements.category
                    current_budget = state.requirements.budget

                if current_product_title:
                    target_store = selected_store_id(turn.message)
                    draft = MarketDraft(
                        mode="discovery",
                        product_name=current_product_title[:100],
                        budget=current_budget,
                        preferences_answered=True,
                        attributes={
                            k: v for k, v in attrs.items() if not k.startswith("priority_")
                        },
                        selected_store_id=target_store,
                        site_research_requested=target_store is not None,
                    )
                    state = ConversationState.model_validate(
                        state.model_dump() | {"market_draft": draft, "awaiting": None}
                    )
                    if target_store:
                        return await self._collect_market_details(state, turn.message)
                    return self._reply(
                        state,
                        "needs_input",
                        self._text(
                            state,
                            "Which store would you like to compare with—Myntra, Amazon, or Flipkart?",
                            "Kaunse store ke saath compare karna hai—Myntra, Amazon, ya Flipkart?",
                        ),
                        market_draft=draft,
                    )
            if (
                state.active_market is not None
                and meaning.reference == "selected"
                and meaning.comparison_indices is None
            ):
                result = rank_offers(
                    state.active_market,
                    now=self.orchestrator.ai.clock(),
                    config=self.orchestrator.ai.config,
                    language=state.language,
                )
                return self._reply(
                    state,
                    "working" if result.status == "searching" else "complete",
                    result.message,
                    market_result=result,
                )
            return self._compare(state, meaning, busy=busy)
        selected = state.selected_id
        if meaning.reference == "ordinal":
            selected = (
                state.products[meaning.ordinal - 1].product_id
                if meaning.ordinal <= len(state.products)
                else None
            )
        elif meaning.reference == "previous":
            selected = state.previous_id
        elif selected is None and len(state.products) == 1:
            selected = state.products[0].product_id
        if (
            selected is None
            and not state.products
            and meaning.reference == "selected"
            and meaning.intent == "product_question"
            and turn.target is not None
            and not busy
        ):
            request = AIRequest(
                request_id=turn.request_id,
                message=turn.message,
                language=state.language,
                history=list(state.history[:-1][-6:]),
                available_tools=list(turn.available_tools),
            )
            run = self.orchestrator.start(principal, request, turn.target)
            run = await self.orchestrator.advance(run, principal, expected_version=run.version)
            return self._run_reply(state, run)
        if selected is None:
            return self._reply(
                state,
                "needs_input",
                self._text(
                    state,
                    "Which product do you mean? Select one from the visible list.",
                    "Kaunsa product? Visible list se ek choose karo.",
                ),
            )
        previous = state.selected_id if state.selected_id != selected else state.previous_id
        state = ConversationState.model_validate(
            state.model_dump()
            | {
                "selected_id": selected,
                "previous_id": previous,
            }
        )
        if meaning.intent == "reviews":
            return self._reply(
                state,
                "needs_input",
                self._text(
                    state,
                    "Review evidence is not supported yet.",
                    "Review evidence support abhi baaki hai.",
                ),
            )
        product = next(p for p in state.products if p.product_id == selected)
        grant = turn.authorization if meaning.intent in {"select_variant", "add_to_cart"} else None
        if grant and meaning.slots.colour:
            matches = [
                v for v in product.variants if meaning.slots.colour in v.label.casefold().split()
            ]
            if len(matches) != 1 or matches[0].variant_id != grant.variant_id:
                return self._reply(
                    state,
                    "needs_input",
                    self._text(
                        state,
                        "The requested colour does not match the authorized variant. Confirm it.",
                        "Colour aur authorized variant match nahi hain. Variant confirm karo.",
                    ),
                )
        if grant and state.requirements.budget is not None:
            if grant.currency != state.currency:
                return self._reply(
                    state,
                    "needs_input",
                    self._text(
                        state,
                        "The action currency differs from your budget currency. Confirm it.",
                        "Action aur budget ki currency alag hai. Pehle currency confirm karo.",
                    ),
                )
            grant = MutationAuthorization.model_validate(
                grant.model_dump()
                | {
                    "max_unit_price": min(grant.max_unit_price, state.requirements.budget),
                }
            )
        request = AIRequest(
            request_id=turn.request_id,
            message=turn.message,
            language=state.language,
            history=list(state.history[:-1][-6:]),
            product=product,
            available_tools=list(turn.available_tools),
            authorization=grant,
        )
        # Read-only facts can refer to a saved product without navigating to it.
        if meaning.intent == "product_question":
            response = await self.orchestrator.ai.decide(request)
            if response.status != "tool_proposed":
                status = {
                    "answered": "complete",
                    "needs_input": "needs_input",
                    "blocked": "paused",
                    "error": "error",
                    "cancelled": "cancelled",
                }[response.status]
                return self._reply(
                    state,
                    "chat" if busy and status == "complete" else status,
                    response.message,
                    facts=tuple(response.facts),
                )
            if busy:
                return self._reply(
                    state,
                    "needs_input",
                    self._text(
                        state,
                        "Fresh evidence is needed. Resolve the active action before a new read.",
                        "Fresh evidence chahiye. Pehle active action ka result check karo.",
                    ),
                )
        target = turn.target
        if target is None:
            return self._reply(
                state,
                "needs_input",
                self._text(
                    state,
                    "A current visible browser target is needed before acting.",
                    "Action ke liye current visible browser tab ki information chahiye.",
                ),
            )
        if product.document_id != target.document_id:
            return self._reply(
                state,
                "paused",
                self._text(
                    state,
                    "This product is not the current page. Open and refresh it first.",
                    "Ye product current page par nahi hai. Pehle uski fresh observation chahiye.",
                ),
            )
        run = self.orchestrator.start(principal, request, target)
        run = await self.orchestrator.advance(run, principal, expected_version=run.version)
        return self._run_reply(state, run)

    def _compare_market_offers(
        self, state: ConversationState, meaning: Meaning, *, busy: bool
    ) -> ConversationReply:
        indices = meaning.comparison_indices
        if any(index > len(state.market_display_ids) for index in indices):
            return self._reply(
                state,
                "needs_input",
                self._text(
                    state,
                    "Choose two offers from the last displayed search results.",
                    "Last displayed search results se do offers choose karo.",
                ),
            )
        result, answer = answer_market(
            state.active_market,
            "comparison",
            pair_ids=tuple(state.market_display_ids[index - 1] for index in indices),
            now=self.orchestrator.ai.clock(),
            config=self.orchestrator.ai.config,
            language=state.language,
        )
        return self._reply(
            state,
            "needs_input" if answer.status == "needs_input" else "chat" if busy else "complete",
            answer.message,
            market_result=result,
            market_answer=answer,
        )

    def _market_question(
        self,
        state: ConversationState,
        meaning: Meaning,
        *,
        busy: bool,
    ) -> ConversationReply:
        market = state.active_market
        offer_id = None
        if market is not None and meaning.reference == "ordinal":
            if meaning.ordinal <= len(state.market_display_ids):
                offer_id = state.market_display_ids[meaning.ordinal - 1]
            else:
                market = None
        if market is None or meaning.reference == "previous":
            return self._reply(
                state,
                "needs_input",
                self._text(
                    state,
                    "A saved search and an unambiguous displayed offer reference are needed.",
                    "Saved search aur clear displayed offer reference chahiye.",
                ),
            )
        result, answer = answer_market(
            market,
            meaning.intent.removeprefix("market_"),
            offer_id=offer_id,
            now=self.orchestrator.ai.clock(),
            config=self.orchestrator.ai.config,
            language=state.language,
        )
        status = "needs_input" if answer.status == "needs_input" else "chat" if busy else "complete"
        return self._reply(
            state,
            status,
            answer.message,
            market_result=result,
            market_answer=answer,
        )

    def _open_offer(
        self,
        state: ConversationState,
        meaning: Meaning,
        target: BrowserTarget | None,
    ) -> ConversationReply:
        market = state.active_market
        if market is None or target is None or not target.visible:
            return self._reply(
                state,
                "needs_input",
                self._text(
                    state,
                    "A verified offer search and current visible tab are needed.",
                    "Verified offers aur current visible tab ki information chahiye.",
                ),
            )
        result = rank_offers(
            market,
            now=self.orchestrator.ai.clock(),
            config=self.orchestrator.ai.config,
            language=state.language,
        )
        offer_id = None
        if meaning.reference == "ordinal" and meaning.ordinal <= len(state.market_display_ids):
            offer_id = state.market_display_ids[meaning.ordinal - 1]
        elif meaning.reference == "selected" and len(result.cheapest_offer_ids) == 1:
            offer_id = result.cheapest_offer_ids[0]
        if offer_id is None:
            return self._reply(
                state,
                "needs_input",
                self._text(
                    state,
                    "Choose an offer from the displayed ranking; "
                    "a unique cheapest offer is not confirmed.",
                    "Displayed ranking se exact offer choose karo; "
                    "ek unique cheapest offer confirm nahi hai.",
                ),
            )
        try:
            action = propose_navigation(
                market,
                principal=state.principal,
                target=target,
                offer_id=offer_id,
                now=self.orchestrator.ai.clock(),
                config=self.orchestrator.ai.config,
            )
        except ValueError:
            return self._reply(
                state,
                "needs_input",
                self._text(
                    state,
                    "That offer needs fresh verification before opening. "
                    "Please refresh the search.",
                    "Offer kholne se pehle fresh verification chahiye. Search refresh karo.",
                ),
            )
        return self._reply(
            state,
            "ready_to_navigate",
            self._text(
                state,
                "Offer navigation is proposed. Waiting for visible-browser page evidence.",
                "Offer kholne ka proposal taiyar hai. "
                "Visible browser ke page evidence ka wait hai.",
            ),
            pending_navigation=action,
            navigation=action,
        )

    def accept_navigation_receipt(
        self,
        state: ConversationState,
        principal: Principal,
        receipt: NavigationReceipt,
        *,
        expected_version: int,
    ) -> ConversationReply:
        state = self._check(state, principal, expected_version)
        action = state.pending_navigation
        if action is None:
            raise ConversationError("NO_PENDING_NAVIGATION")
        product = verify_navigation(
            action,
            receipt,
            principal=principal,
            now=self.orchestrator.ai.clock(),
            config=self.orchestrator.ai.config,
        )
        if product is None:
            return self._reply(
                state,
                "needs_input",
                self._text(
                    state,
                    "The browser could not verify the requested offer page.",
                    "Browser requested offer ka page verify nahi kar saka.",
                ),
                pending_navigation=None,
            )
        products = tuple(p for p in state.products if p.product_id != product.product_id)[-9:] + (
            product,
        )
        previous = (
            state.selected_id if state.selected_id != product.product_id else state.previous_id
        )
        if previous not in {p.product_id for p in products}:
            previous = None
        market = state.active_market
        verification = OfferPageVerification(proposal=action, product=product)
        changed = verification.changed
        if changed:
            # Contradicted listing evidence must not keep winning in cached rankings.
            receipts = tuple(
                receipt.model_copy(update={"status": "failed", "offers": ()})
                if any(offer.offer_id == action.offer.offer_id for offer in receipt.offers)
                else receipt
                for receipt in market.receipts
            )
            market = MarketSearch.model_validate(
                market.model_dump()
                | {
                    "version": market.version + 1,
                    "receipts": receipts,
                }
            )
        message = self._text(
            state,
            "The requested offer page is verified. Fresh product evidence is selected.",
            "Requested offer ka page verify ho gaya. Fresh product evidence select ho gaya hai.",
        )
        if changed:
            message += " " + verification.explanation(state.language)
        return self._reply(
            state,
            "complete",
            message,
            pending_navigation=None,
            active_market=market,
            products=products,
            selected_id=product.product_id,
            previous_id=previous,
            market_display_ids=() if changed else state.market_display_ids,
            facts=product_facts(product)[:10],
            offer_verification=verification,
        )

    async def _collect_market_details(
        self,
        state: ConversationState,
        message: str,
        *,
        initial: bool = False,
    ) -> ConversationReply:
        draft = state.market_draft
        normalized = " ".join(
            message.casefold().translate(str.maketrans("", "", ",.!?।")).split()
        )
        research_requested = explicit_market_research_request(message)
        affirmation = normalized in {
            "confirm",
            "haan confirm",
            "yes confirm",
            "haan",
            "han",
            "hnn",
            "hain",
            "haan ji",
            "han ji",
            "yes",
            "हाँ",
            "हां",
        }
        named_store = selected_store_id(message)
        named_stores = selected_store_ids(message)
        comparison_requested = explicit_store_comparison_request(message)
        # A general discovery draft does not grant cross-store research.  Once
        # its product/budget details are complete, a named supported store is
        # the next required answer.  Treating a bare "haan" as confirmation
        # here used to re-enter the generic research branch and repeat its
        # prompt without advancing durable state.
        site_selection_pending = bool(
            draft.mode == "discovery"
            and draft.missing is None
            and not draft.selected_store_id
            and not draft.comparison_store_ids
            and not initial
        )
        if site_selection_pending and named_store is None and (
            affirmation or research_requested
        ):
            return self._reply(
                state,
                "needs_input",
                site_selection_prompt(state.language),
                market_draft=draft,
            )
        # Bare affirmations only mean confirmation outside an unresolved
        # store-choice state. They never select a retailer implicitly.
        confirmation = affirmation and not site_selection_pending
        # A store mention is only actionable after the discovery details were
        # collected.  This keeps an initial free-form request on the normal
        # safe extraction path instead of treating it as browser authorization.
        selected_site_request = (named_store is not None or comparison_requested) and not initial and draft.missing is None
        continuing_selected_site = bool(
            draft.site_research_requested and (draft.selected_store_id or draft.comparison_store_ids)
        )
        # On an initial free-form request, words such as "search" and "find"
        # describe the user's shopping goal; they are not an authorization to
        # skip deterministic product extraction.  Only a later explicit
        # research follow-up can advance an already collected draft.
        if confirmation or (research_requested and not initial) or selected_site_request or continuing_selected_site:
            # A discovery request with a product and an explicit budget is
            # sufficient for bounded, non-purchasing research.  Preferences
            # such as fabric or embroidery remain optional refinements; they
            # cannot block an explicit later "search options" request.
            ready_for_discovery_research = (
                research_requested
                and draft.mode == "discovery"
                and draft.product_name is not None
                and draft.budget is not None
            )
            if draft.missing and not ready_for_discovery_research:
                return self._reply(state, "needs_input", draft.prompt(state.language))
            # Initial browsing needs a validated ceiling for the India catalogue.
            # This applies to exact products too: otherwise ConversationReply
            # could advertise ready work while Brain correctly retained a
            # budget clarification plan, leaving worker consent impossible.
            if draft.budget is None and state.requirements.budget is None:
                return self._reply(
                    state,
                    "needs_input",
                    self._text(
                        state,
                        "What maximum budget in INR should I use? You can reply with one number.",
                        "Maximum budget INR mein kitna rakhen? Ek number mein bata dijiye.",
                    ),
                    market_draft=draft,
                )
            if not self.stores:
                return self._reply(
                    state,
                    "needs_input",
                    self._text(
                        state,
                        "Details are complete, but supported store adapters are not configured. No websites have been searched.",
                        "Details complete hain, lekin store adapters configure nahi hain. Koi website search nahi hui hai.",
                    ),
                    market_draft=draft,
                )
            if comparison_requested:
                draft = MarketDraft.model_validate(
                    draft.model_dump()
                    | {
                        "selected_store_id": None,
                        "comparison_store_ids": named_stores,
                        "comparison_requested": True,
                        "site_research_requested": True,
                    }
                )
            elif named_store is not None:
                draft = MarketDraft.model_validate(
                    draft.model_dump()
                    | {
                        "selected_store_id": named_store,
                        "comparison_store_ids": (),
                        "comparison_requested": False,
                        "site_research_requested": True,
                    }
                )
            scope_ids = draft.comparison_store_ids or ((draft.selected_store_id,) if draft.selected_store_id else ())
            if not scope_ids:
                return self._reply(
                    state, "needs_input", site_selection_prompt(state.language), market_draft=draft
                )
            selected_stores = tuple(store for store in self.stores if store.store_id in scope_ids)
            if len(selected_stores) != len(scope_ids):
                return self._reply(
                    state,
                    "needs_input",
                    self._text(
                        state,
                        "One or more selected stores are not configured for supported research. Choose supported sites again.",
                        "Ek ya zyada selected stores supported research ke liye configured nahi hain. Supported sites phir se choose kijiye.",
                    ),
                    market_draft=draft.model_copy(
                        update={"selected_store_id": None, "comparison_store_ids": (), "comparison_requested": False, "site_research_requested": False}
                    ),
                )
            if draft.mode == "discovery" and needs_lehenga_audience(draft) and re.search(
                r"\b(?:women|woman|ladies|lady|adult|girls?|kids?|children)\b", message, re.I
            ):
                # The selected-site request remains pending while this one
                # relevance clarification is answered; do not make the person
                # restate either a single store or an explicit comparison scope.
                draft = collect_general_details(draft, message)
            if draft.mode == "discovery" and needs_lehenga_audience(draft):
                return self._reply(
                    state, "needs_input", lehenga_audience_prompt(state.language), market_draft=draft
                )
            state = self._retain_market_draft_requirements(state, draft)
            return self.begin_market_search(
                state,
                state.principal,
                identity=draft.identity() if draft.mode == "exact" else None,
                discovery=draft.discovery() if draft.mode == "discovery" else None,
                category=draft.category,
                max_total=draft.budget,
                use_saved_budget=False,
                delivery_context=draft.postcode or "delivery not specified",
                stores=selected_stores,
                research_scope="cross_store_comparison" if draft.comparison_requested else "selected_store",
                expected_version=state.version,
            )
        config = self.orchestrator.ai.config
        detail_sem = self.detail_capacity
        try:
            async with asyncio.timeout(config.capacity_wait_seconds):
                await detail_sem.acquire()
        except TimeoutError:
            return self._reply(
                state,
                "error",
                self._text(
                    state,
                    "Detail understanding is busy. Please retry.",
                    "Details samajhne ki capacity busy hai. Dobara try karo.",
                ),
            )
        try:
            # Drafts contain mutable maps despite frozen contracts. Never expose
            # the saved checkpoint or validation baseline to an async adapter.
            private = MarketDraft.model_validate(draft.model_dump())
            # The runtime's chat provider is also wired as a detail adapter.
            # Prefer the existing literal extractor when a validated shopping
            # draft/request is present, so provider schema failures cannot
            # discard clear product, budget, and colour constraints.
            extractor = (
                OfflineDetailInterpreter()
                if getattr(self.detail_interpreter, "name", None) == "chat"
                and (draft.product_kind is not None or is_shopping_request(message))
                else self.detail_interpreter
            )
            async with asyncio.timeout(config.timeout_seconds):
                raw = await extractor.extract(message, private)
            draft = validate_detail_proposal(draft, raw, message)
        except asyncio.CancelledError:
            raise
        except TimeoutError:
            return self._reply(
                state,
                "error",
                self._text(
                    state,
                    "Detail understanding timed out. Please retry.",
                    "Details samajhne mein timeout hua. Dobara try karo.",
                ),
            )
        except Exception:
            return self._reply(
                state,
                "needs_input",
                (
                    ""
                    if initial
                    else self._text(
                        state,
                        "I could not safely read that detail. ",
                        "Ye detail clear nahi hui. ",
                    )
                )
                + draft.prompt(state.language),
            )
        finally:
            detail_sem.release()
        state = self._retain_market_draft_requirements(state, draft)
        return self._reply(
            state,
            "needs_input",
            draft.prompt(state.language),
            market_draft=draft,
        )

    def _compare(
        self, state: ConversationState, meaning: Meaning, *, busy: bool
    ) -> ConversationReply:
        products = {p.product_id: p for p in state.products}
        pair = None
        if meaning.comparison_indices:
            left_index, right_index = meaning.comparison_indices
            if max(left_index, right_index) <= len(state.products):
                pair = (state.products[left_index - 1], state.products[right_index - 1])
        elif state.selected_id:
            other = None
            if meaning.reference == "previous":
                other = state.previous_id
            elif meaning.reference == "ordinal" and meaning.ordinal <= len(state.products):
                other = state.products[meaning.ordinal - 1].product_id
            elif meaning.reference == "selected":
                other = state.previous_id or (
                    next((key for key in products if key != state.selected_id), None)
                    if len(products) == 2
                    else None
                )
            if other and other != state.selected_id:
                pair = (products[state.selected_id], products[other])
        elif len(products) == 2 and meaning.reference == "selected":
            pair = tuple(state.products)
        if pair is None:
            return self._reply(
                state,
                "needs_input",
                self._text(
                    state,
                    "Which two products should I compare? Select them from the visible list.",
                    "Kaunse do products compare karne hain? Visible list se choose karo.",
                ),
            )
        try:
            comparison = compare_products(
                *pair, now=self.orchestrator.ai.clock(), config=self.orchestrator.ai.config
            )
        except ComparisonError as exc:
            return self._reply(
                state,
                "needs_input",
                self._text(
                    state,
                    f"Fresh, distinct product evidence is needed ({exc}).",
                    f"Fresh aur distinct product evidence chahiye ({exc}).",
                ),
            )
        return self._reply(
            state,
            "chat" if busy else "complete",
            comparison.render(state.language),
            comparison=comparison,
        )

    def _pause_message(self, state: ConversationState, run: RunState) -> str:
        # Deterministic wording also feeds speech. Never echo executor-supplied codes.
        if run.recovery_required:
            return self._text(
                state,
                "The cart update is not confirmed. Bring the shopping tab to the foreground "
                "and resume so I can check the cart. I will not repeat the add action.",
                "Cart update confirm nahi hua hai. Shopping tab saamne laakar resume karo; "
                "main cart check karunga. Add action dobara nahi karunga.",
            )
        messages = {
            "CART_COVERAGE_INCOMPLETE": (
                "I could not read the complete cart, so its quantity is unconfirmed. "
                "Let the cart finish loading, then resume to check again.",
                "Poora cart read nahi hua, isliye quantity confirm nahi hai. "
                "Cart load hone do, phir resume karo taaki dobara check kar sakun.",
            ),
            "TAB_NOT_FOREGROUND": (
                "Bring the shopping tab to the foreground, then resume to continue.",
                "Shopping tab saamne lao, phir continue karne ke liye resume karo.",
            ),
            "ACTION_EXPIRED": (
                "The page check timed out. Return to the shopping tab and resume to try again.",
                "Page check ka time khatam ho gaya. Shopping tab par aakar resume karo.",
            ),
            "PRICE_LIMIT": (
                "The current price exceeds your confirmed limit. Review the price "
                "before confirming another cart request.",
                "Current price tumhari confirmed limit se zyada hai. "
                "Naya cart request confirm karne se pehle price check karo.",
            ),
            "VARIANT_NOT_VERIFIED": (
                "I could not confirm the requested variant on the page. "
                "Check the selection before continuing.",
                "Page par requested variant confirm nahi hua. "
                "Continue karne se pehle selection check karo.",
            ),
            "USER_PAUSED": (
                "The task is paused. Resume when you are ready to continue.",
                "Task pause hai. Taiyaar ho to continue karne ke liye resume karo.",
            ),
        }
        return self._text(
            state,
            *messages.get(
                run.pause_code,
                (
                    "I could not verify this step, so the task is paused. "
                    "Check the shopping page before resuming.",
                    "Ye step verify nahi hua, isliye task pause hai. "
                    "Resume karne se pehle shopping page check karo.",
                ),
            ),
        )

    def _run_reply(self, state: ConversationState, run: RunState) -> ConversationReply:
        if run.pending:
            progress = {
                "read_product": (
                    "I am checking the product page.",
                    "Main product page check kar raha hoon.",
                ),
                "read_cart": ("I am checking the cart.", "Main cart check kar raha hoon."),
                "select_variant": (
                    "I am selecting the requested variant.",
                    "Main requested variant select kar raha hoon.",
                ),
                "add_to_cart": (
                    "I am updating the requested cart quantity.",
                    "Main requested cart quantity update kar raha hoon.",
                ),
            }[run.pending.tool.name]
            return self._reply(
                state,
                "awaiting_browser",
                self._text(state, *progress),
                action=run.pending,
                active_run=run,
                awaiting=None,
            )
        status = {
            "ready": "working",
            "needs_input": "needs_input",
            "paused": "paused",
            "succeeded": "complete",
            "failed": "error",
            "cancelled": "cancelled",
        }[run.status]
        message = run.summary or (run.last_response.message if run.last_response else None)
        if run.status == "ready":
            message = self._text(
                state,
                "Observation received. I can check the next step.",
                "Observation mil gayi. Ab agla step check kar sakta hoon.",
            )
        if run.status == "paused":
            message = self._pause_message(state, run)
        return self._reply(
            state,
            status,
            message or "Task stopped.",
            active_run=run,
            facts=tuple(run.last_response.facts) if run.last_response else (),
        )

    async def advance(
        self, state: ConversationState, principal: Principal, *, expected_version: int
    ) -> ConversationReply:
        state = self._check(state, principal, expected_version)
        if state.active_run is None:
            raise ConversationError("NO_ACTIVE_RUN")
        run = await self.orchestrator.advance(
            state.active_run, principal, expected_version=state.active_run.version
        )
        return self._run_reply(state, run)

    def accept_result(
        self,
        state: ConversationState,
        principal: Principal,
        result: BrowserResult,
        *,
        expected_version: int,
    ) -> ConversationReply:
        state = self._check(state, principal, expected_version)
        if state.active_run is None:
            raise ConversationError("NO_ACTIVE_RUN")
        run = self.orchestrator.accept_result(
            state.active_run, principal, result, expected_version=state.active_run.version
        )
        product = run.request.product
        products = tuple(
            product if product and p.product_id == product.product_id else p for p in state.products
        )
        selected = state.selected_id
        if product and product.product_id not in {p.product_id for p in products}:
            products = (*products, product)[-10:]
            selected = selected or product.product_id
        state = ConversationState.model_validate(
            state.model_dump()
            | {
                "products": products,
                "selected_id": selected,
            }
        )
        return self._run_reply(state, run)

    def resume(
        self,
        state: ConversationState,
        principal: Principal,
        target: BrowserTarget,
        *,
        expected_version: int,
    ) -> ConversationReply:
        state = self._check(state, principal, expected_version)
        if state.active_run is None:
            raise ConversationError("NO_ACTIVE_RUN")
        run = self.orchestrator.resume(
            state.active_run, principal, target, expected_version=state.active_run.version
        )
        return self._run_reply(state, run)

    def expire_pending(
        self, state: ConversationState, principal: Principal, *, expected_version: int
    ) -> ConversationReply:
        state = self._check(state, principal, expected_version)
        if state.active_run is None:
            raise ConversationError("NO_ACTIVE_RUN")
        run = self.orchestrator.expire_pending(
            state.active_run, principal, expected_version=state.active_run.version
        )
        return self._run_reply(state, run)
