"""Saarthi Brain v1: bounded planning over the durable conversation checkpoint.

This module deliberately records decisions and evidence boundaries, not hidden
reasoning. It never executes a browser/search action; the existing runtime and
receipt pipeline remain the only executors and sources of product facts.
"""

from __future__ import annotations

import re
from typing import Annotated, Literal
from uuid import uuid4

from pydantic import Field, model_validator

from shopping_ai.intents import Requirements
from shopping_ai.models import Contract, Identifier, Message, ShortText

ConstraintName = Literal[
    "category", "budget", "occasion", "colour", "style", "size", "delivery_preference"
]
BrainStepKind = Literal["clarify", "research_market", "rank_verified_offers"]
BrainPlanStatus = Literal[
    "idle", "needs_input", "proposed", "active", "cancelled", "failed", "completed"
]
BrainActivityKind = Literal[
    "constraints_updated",
    "correction",
    "plan_proposed",
    "model_unavailable",
    "cancelled",
    "receipt",
    "failure",
    "model_reply",
]
BrainActivitySource = Literal["deterministic", "model", "tool"]


class BrainCorrection(Contract):
    field: ConstraintName
    previous: ShortText | None = None
    current: ShortText
    source: Literal["user", "verified_runtime"] = "verified_runtime"


class BrainMemory(Contract):
    """Only validated runtime requirements may become confirmed memory."""

    confirmed: Requirements = Field(default_factory=Requirements)
    inferred: Requirements = Field(default_factory=Requirements)
    pending: tuple[ConstraintName, ...] = Field(default=(), max_length=7)
    corrections: tuple[BrainCorrection, ...] = Field(default=(), max_length=20)

    @model_validator(mode="after")
    def distinct_pending(self):
        if len(self.pending) != len(set(self.pending)):
            raise ValueError("Pending constraints must be distinct")
        return self


class BrainEvidence(Contract):
    """Pointers to observed data only; no model-generated product claims."""

    observed_product_ids: tuple[Identifier, ...] = Field(default=(), max_length=10)
    research_receipt_ids: tuple[Identifier, ...] = Field(default=(), max_length=32)
    assumptions: tuple[ShortText, ...] = Field(default=(), max_length=8)


class BrainPlanStep(Contract):
    step_id: Identifier
    kind: BrainStepKind
    depends_on: tuple[Identifier, ...] = Field(default=(), max_length=3)
    tool_requirement: Literal["market_research", "verified_ranking"] | None = None
    completion_condition: ShortText
    requires_authorization: bool = False

    @model_validator(mode="after")
    def bounded_tool_mapping(self):
        expected = {
            "clarify": None,
            "research_market": "market_research",
            "rank_verified_offers": "verified_ranking",
        }[self.kind]
        if self.tool_requirement != expected:
            raise ValueError("Plan step has an invalid tool requirement")
        if self.kind == "clarify" and self.depends_on:
            raise ValueError("Clarification cannot depend on another step")
        return self


class BrainPlan(Contract):
    task_id: Identifier = Field(default_factory=lambda: "brain." + uuid4().hex)
    version: Annotated[int, Field(strict=True, ge=0)] = 0
    status: BrainPlanStatus = "idle"
    goal: ShortText | None = None
    steps: tuple[BrainPlanStep, ...] = Field(default=(), max_length=4)

    @model_validator(mode="after")
    def coherent_plan(self):
        ids = [step.step_id for step in self.steps]
        if len(ids) != len(set(ids)):
            raise ValueError("Plan step IDs must be distinct")
        known: set[str] = set()
        for step in self.steps:
            if any(item not in known for item in step.depends_on):
                raise ValueError("Plan dependencies must refer to earlier steps")
            known.add(step.step_id)
        if self.status == "idle" and (self.goal is not None or self.steps):
            raise ValueError("Idle plans cannot have a goal or steps")
        if self.status in {"needs_input", "proposed", "active"} and (
            not self.goal or not self.steps
        ):
            raise ValueError("Active/proposed plans require a goal and steps")
        return self


class BrainActivity(Contract):
    event_id: Identifier
    kind: BrainActivityKind
    detail: ShortText
    source: BrainActivitySource


class BrainState(Contract):
    """Persisted, bounded, observable state; it intentionally contains no chain-of-thought."""

    version: Annotated[int, Field(strict=True, ge=0)] = 0
    reasoning_mode: Literal["limited", "model"] = "limited"
    memory: BrainMemory = Field(default_factory=BrainMemory)
    evidence: BrainEvidence = Field(default_factory=BrainEvidence)
    plan: BrainPlan = Field(default_factory=BrainPlan)
    suggested_clarification: ShortText | None = None
    activity: tuple[BrainActivity, ...] = Field(default=(), max_length=24)


class BrainReasoningInput(Contract):
    """Bounded data passed to an optional reasoning adapter; never credentials or facts."""

    conversation_version: Annotated[int, Field(strict=True, ge=0)]
    message: ShortText
    confirmed: Requirements
    inferred: Requirements = Field(default_factory=Requirements)
    pending: tuple[ConstraintName, ...] = Field(default=(), max_length=7)
    # The deterministic dialogue state authorizes these targets.  A model may
    # phrase one of their questions naturally, but cannot invent a new data
    # collection step or repeat a value the user already supplied.
    clarification_targets: tuple[ConstraintName, ...] = Field(default=(), max_length=7)
    history: tuple[Message, ...] = Field(default=(), max_length=8)
    evidence: BrainEvidence = Field(default_factory=BrainEvidence)
    available_capabilities: tuple[Literal["market_research", "verified_ranking"], ...] = Field(
        default=("verified_ranking",), max_length=2
    )
    research_authorized: bool = False
    cancelled: bool = False


class BrainModelOutput(Contract):
    """Schema an optional reasoning adapter must satisfy before Brain may use it.

    It can request clarification or propose a bounded research plan, never assert
    product facts or execute a tool.
    """

    # ``mail`` is a routing observation only. The browser routes Mail to its
    # authenticated skill before Brain can execute anything; it never grants a
    # Gmail tool or lets a model claim that an email exists.
    intent: Literal["requirements", "correction", "research", "mail", "cancel", "unknown"] = (
        "unknown"
    )
    next_action: Literal["clarify", "propose_research", "none"]
    # Classifies a future Mail handoff only. It does not expose Gmail data or
    # permit a model to execute a Mail tool; the authenticated skill remains
    # the sole router/executor.
    mail_operation: Literal["read", "search", "summarize", "draft", "reply"] | None = None
    missing: tuple[ConstraintName, ...] = Field(default=(), max_length=7)
    clarification: ShortText | None = None
    inferred_updates: Requirements = Field(default_factory=Requirements)
    plan: BrainPlan | None = None

    @model_validator(mode="after")
    def safe_shape(self):
        if self.mail_operation is not None and self.intent != "mail":
            raise ValueError("Mail operation requires Mail intent")
        if self.intent == "mail" and self.next_action != "none":
            raise ValueError("Mail intent cannot propose a Brain action")
        if self.next_action == "propose_research":
            if self.plan is None or self.plan.status != "proposed" or self.clarification:
                raise ValueError("Research output requires a proposed plan")
        elif self.next_action == "clarify":
            if not self.clarification or not self.missing or self.plan is not None:
                raise ValueError("Clarification output requires only a clarification")
        elif self.plan is not None or self.clarification:
            raise ValueError("Only research output may include a plan")
        return self


def validate_model_output(value: object) -> BrainModelOutput:
    """Single validation boundary for any future ChatProvider reasoning method."""
    return BrainModelOutput.model_validate(value)


class BrainOrchestrator:
    """Central, deterministic next-action selector for the first Brain vertical slice."""

    def __init__(self, *, reasoning_available: bool):
        self.reasoning_available = reasoning_available

    @staticmethod
    def _pending(requirements: Requirements) -> tuple[ConstraintName, ...]:
        missing: list[ConstraintName] = []
        for key in ("category", "budget"):
            if getattr(requirements, key) is None:
                missing.append(key)
        return tuple(missing)

    @staticmethod
    def _research_requested(text: str) -> bool:
        return bool(
            re.search(
                r"\b(?:show|find|search|research|best\s+options|options|dikh(?:ao|aiye))\b",
                text.casefold(),
            )
        )

    @staticmethod
    def _confirmed_requirements(state) -> Requirements:
        """Merge existing validated requirement and market-draft facts.

        Store-backed dialogue places early discovery details in ``MarketDraft``.
        This mapper reads only its validated fields and literal user words already
        retained in the durable history; it never accepts an LLM-only value.
        """
        values = state.requirements.model_dump()
        history = " ".join(item.text.casefold() for item in state.history if item.role == "user")
        draft = getattr(state, "market_draft", None)
        if draft is not None:
            if values["budget"] is None and draft.budget is not None:
                values["budget"] = draft.budget
            if values["category"] is None and draft.product_kind:
                values["category"] = (
                    "lehenga-choli"
                    if re.search(r"\blehenga\b|लहंगा", history)
                    else draft.product_kind
                )
            if values["colour"] is None and draft.attributes.get("colour"):
                values["colour"] = draft.attributes["colour"]
            if values["size"] is None and draft.attributes.get("size"):
                values["size"] = draft.attributes["size"]
        # Once a valid research plan exists the draft is intentionally cleared
        # from the public conversation state. Its confirmed, deterministic
        # discovery constraints remain in the owned MarketSearch checkpoint and
        # must still feed the durable Brain plan.
        market = getattr(state, "active_market", None)
        if market is not None:
            if values["budget"] is None and market.max_total is not None:
                values["budget"] = market.max_total
            if market.discovery is not None:
                from shopping_ai.market_dialogue import product_kind

                if values["category"] is None:
                    values["category"] = product_kind(market.discovery.query) or market.discovery.category
                if values["colour"] is None and market.discovery.preferences.get("colour"):
                    values["colour"] = market.discovery.preferences["colour"]
                if values["size"] is None and market.discovery.preferences.get("size"):
                    values["size"] = market.discovery.preferences["size"]
        if values["occasion"] is None and re.search(r"\b(?:wedding|shaadi|shadi)\b|शादी", history):
            values["occasion"] = "wedding"
        if values["use_case"] is None and values["occasion"] == "wedding":
            values["use_case"] = "wedding"
        if values["style"] is None and re.search(
            r"\b(?:two[ -]?piece|2[ -]?piece)\b|(?:टू|दो)\s*पीस", history
        ):
            values["style"] = "two-piece"
        return Requirements.model_validate(values)

    @staticmethod
    def _activity(
        state: BrainState,
        kind: BrainActivityKind,
        detail: str,
        source: BrainActivitySource = "deterministic",
    ) -> tuple[BrainActivity, ...]:
        event = BrainActivity(
            event_id="brain." + uuid4().hex, kind=kind, detail=detail, source=source
        )
        return (*state.activity, event)[-24:]

    def model_input(self, state, *, capabilities: tuple[str, ...]) -> BrainReasoningInput:
        """Build a privacy-minimised adapter request from the durable checkpoint."""
        brain = state.brain
        latest = next((item.text for item in reversed(state.history) if item.role == "user"), "")
        allowed = tuple(
            item for item in capabilities if item in {"market_research", "verified_ranking"}
        )
        targets: list[ConstraintName] = list(brain.memory.pending)
        if state.awaiting is not None:
            targets.append(state.awaiting)
        draft = getattr(state, "market_draft", None)
        # Required slots always take precedence over optional discovery
        # preferences, matching the deterministic dialogue's current prompt.
        if draft is not None and not targets:
            if draft.missing == "product":
                targets.append("category")
            elif draft.missing == "preferences":
                # These are the only discovery preferences that map to the
                # durable requirement schema.  The existing detail dialogue
                # remains responsible for exact product attributes.
                targets.extend(("colour", "style", "size"))
            elif draft.missing == "postcode":
                targets.append("delivery_preference")
            elif draft.missing == "attributes":
                targets.extend(("colour", "size"))
        targets = [
            target
            for target in dict.fromkeys(targets)
            if getattr(brain.memory.confirmed, target) is None
        ]
        return BrainReasoningInput(
            conversation_version=state.version,
            message=latest or "No user text",
            confirmed=brain.memory.confirmed,
            inferred=brain.memory.inferred,
            pending=brain.memory.pending,
            clarification_targets=tuple(targets),
            history=tuple(state.history[-8:]),
            evidence=brain.evidence,
            available_capabilities=allowed,
            research_authorized=self._research_requested(latest),
            cancelled=brain.plan.status == "cancelled",
        )

    @staticmethod
    def _safe_clarification(text: str, missing: tuple[ConstraintName, ...]) -> bool:
        """Keep a model's spoken text to a bounded, non-factual question.

        The model's structured fields are still untrusted.  This deliberately
        narrow filter does not try to verify product prose; it accepts only a
        single question about a known pending shopping constraint.
        """
        normalized = " ".join(text.split())
        lowered = normalized.casefold()
        forbidden = (
            "http://",
            "https://",
            "www.",
            "₹",
            "price",
            "offer",
            "review",
            "available",
            "in stock",
            "found",
            "receipt",
            "verified",
            "add to cart",
            "buy now",
            "opened",
            "search complete",
        )
        if (
            len(normalized) > 320
            or not normalized.endswith(("?", "؟"))
            or normalized.count("?") + normalized.count("؟") != 1
            or any(mark in normalized for mark in (".", "!", ";", ":", "\n"))
            or any(item in lowered for item in forbidden)
            or re.search(r"\d", normalized)
        ):
            return False
        question_prefixes = (
            "what ",
            "which ",
            "how ",
            "could ",
            "please ",
            "do you ",
            "would you ",
            "aap",
            "aapka",
            "kitna",
            "kaunsa",
            "kya",
            "आप",
            "कौन",
            "कितना",
            "क्या",
        )
        if not lowered.startswith(question_prefixes):
            return False
        vocabulary = {
            "category": ("product", "item", "outfit", "dress", "चीज", "product"),
            "budget": ("budget", "spend", "rupee", "रुप", "बजट"),
            "occasion": ("occasion", "event", "wedding", "function", "मौका"),
            "colour": ("colour", "color", "shade", "रंग", "colour"),
            "style": ("style", "type", "look", "स्टाइल"),
            "size": ("size", "fit", "साइज़", "साइज"),
            "delivery_preference": ("delivery", "deliver", "पहुंच", "डिलीवरी"),
        }
        return any(word in lowered for target in missing for word in vocabulary[target])

    def apply_model_output(
        self, state: BrainState, context: BrainReasoningInput, value: object
    ) -> BrainState:
        """Apply a validated suggestion without changing confirmed facts or executing work."""
        proposal = validate_model_output(value)
        activity = state.activity
        inferred = state.memory.inferred.model_dump()
        conflicts = []
        for field, candidate in proposal.inferred_updates.model_dump(exclude_none=True).items():
            confirmed = getattr(state.memory.confirmed, field)
            if confirmed is not None and candidate != confirmed:
                conflicts.append(field)
            else:
                inferred[field] = candidate
        if conflicts:
            activity = self._activity(
                BrainState(activity=activity),
                "failure",
                "Ignored conflicting model suggestions: " + ", ".join(conflicts),
                "model",
            )
        memory = BrainMemory(
            confirmed=state.memory.confirmed,
            inferred=Requirements.model_validate(inferred),
            pending=state.memory.pending,
            corrections=state.memory.corrections,
        )
        plan = state.plan
        clarification = state.suggested_clarification
        if proposal.next_action == "clarify":
            allowed_targets = set(context.clarification_targets)
            if not set(proposal.missing) <= allowed_targets or not self._safe_clarification(
                proposal.clarification, proposal.missing
            ):
                raise ValueError("MODEL_UNSAFE_CLARIFICATION")
            clarification = proposal.clarification
            activity = self._activity(
                BrainState(activity=activity),
                "model_reply",
                "Validated model clarification selected",
                "model",
            )
        elif proposal.next_action == "propose_research":
            required = {
                step.tool_requirement for step in proposal.plan.steps if step.tool_requirement
            }
            allowed = set(context.available_capabilities)
            if (
                context.cancelled
                or context.pending
                or not context.research_authorized
                or not required <= allowed
            ):
                activity = self._activity(
                    BrainState(activity=activity),
                    "failure",
                    "Ignored model research proposal outside confirmed capabilities",
                    "model",
                )
            else:
                plan = BrainPlan.model_validate(
                    proposal.plan.model_dump()
                    | {
                        "task_id": state.plan.task_id,
                        "version": state.plan.version + 1,
                    }
                )
                clarification = None
                activity = self._activity(
                    BrainState(activity=activity),
                    "plan_proposed",
                    "Validated model research proposal; no search receipt exists",
                    "model",
                )
        return BrainState(
            version=state.version + 1,
            reasoning_mode="model",
            memory=memory,
            evidence=state.evidence,
            plan=plan,
            suggested_clarification=clarification,
            activity=activity,
        )

    def model_failure(self, state: BrainState) -> BrainState:
        return BrainState(
            version=state.version + 1,
            reasoning_mode="model",
            memory=state.memory,
            evidence=state.evidence,
            plan=state.plan,
            suggested_clarification=state.suggested_clarification,
            activity=self._activity(
                state,
                "failure",
                "Model reasoning unavailable; deterministic state retained",
                "model",
            ),
        )

    def observe(self, state, *, reply_status: str) -> BrainState:
        """Derive state from validated requirements and the current user text only."""
        previous = (
            state.brain if isinstance(getattr(state, "brain", None), BrainState) else BrainState()
        )
        requirements = self._confirmed_requirements(state)
        pending = self._pending(requirements)
        latest = next((item.text for item in reversed(state.history) if item.role == "user"), "")
        activity = previous.activity
        corrections = previous.memory.corrections
        changed = []
        for field in (
            "category",
            "budget",
            "use_case",
            "occasion",
            "colour",
            "style",
            "size",
            "delivery_preference",
        ):
            before = getattr(previous.memory.confirmed, field, None)
            current = getattr(requirements, field, None)
            if current is not None and current != before:
                changed.append(field)
                if before is not None:
                    corrections = (
                        *corrections,
                        BrainCorrection(field=field, previous=str(before), current=str(current)),
                    )[-20:]
        if changed:
            activity = self._activity(
                previous,
                "correction"
                if corrections != previous.memory.corrections
                else "constraints_updated",
                "Updated: " + ", ".join(changed),
            )

        memory = BrainMemory(
            confirmed=requirements,
            inferred=previous.memory.inferred,
            pending=pending,
            corrections=corrections,
        )
        market = getattr(state, "active_market", None)
        receipts = tuple(receipt.task_id for receipt in market.receipts) if market else ()
        evidence = BrainEvidence(
            observed_product_ids=tuple(item.product_id for item in state.products),
            research_receipt_ids=receipts,
            assumptions=(),
        )
        mode: Literal["limited", "model"] = "model" if self.reasoning_available else "limited"
        if mode == "limited" and previous.reasoning_mode != "limited":
            activity = self._activity(
                BrainState(activity=activity),
                "model_unavailable",
                "Limited mode: no reasoning model is configured",
            )

        plan = previous.plan
        # A deterministic selected-store dialogue may create bounded market
        # work after terse follow-ups such as "amazon" then "adult".  That is
        # already an explicit research proposal in durable state; do not make
        # its Brain plan depend on the final clarification repeating verbs
        # such as "search" or "options".  This does not authorize page reads:
        # the extension still requires separately scoped user consent.
        market_research_ready = bool(
            reply_status == "ready_for_search"
            and market is not None
            and market.tasks
            and len(market.receipts) < len(market.tasks)
            and (
                (market.research_scope == "selected_store" and len(market.tasks) == 1)
                or (market.research_scope == "cross_store_comparison" and 2 <= len(market.tasks) <= 4)
            )
        )
        if reply_status == "cancelled":
            if plan.status not in {"idle", "cancelled", "completed", "failed"}:
                plan = BrainPlan.model_validate(
                    plan.model_dump() | {"status": "cancelled", "version": plan.version + 1}
                )
                activity = self._activity(
                    BrainState(activity=activity), "cancelled", "Plan cancelled before execution"
                )
        elif market_research_ready or self._research_requested(latest):
            if pending:
                plan = BrainPlan(
                    status="needs_input",
                    goal="research shopping options",
                    steps=(
                        BrainPlanStep(
                            step_id="clarify-constraints",
                            kind="clarify",
                            completion_condition="Product and budget are confirmed",
                        ),
                    ),
                )
            elif (
                plan.status in {"idle", "needs_input", "cancelled", "completed", "failed"}
                or plan.goal != "research shopping options"
            ):
                plan = BrainPlan(
                    status="proposed",
                    goal="research shopping options",
                    steps=(
                        BrainPlanStep(
                            step_id="research-market",
                            kind="research_market",
                            tool_requirement="market_research",
                            completion_condition="Observed store receipts are returned",
                            requires_authorization=False,
                        ),
                        BrainPlanStep(
                            step_id="rank-verified-offers",
                            kind="rank_verified_offers",
                            depends_on=("research-market",),
                            tool_requirement="verified_ranking",
                            completion_condition="Only receipt-backed offers are ranked",
                            requires_authorization=False,
                        ),
                    ),
                )
                activity = self._activity(
                    BrainState(activity=activity),
                    "plan_proposed",
                    "Proposed bounded research plan; no search receipt exists",
                )
        return BrainState(
            version=previous.version + 1,
            reasoning_mode=mode,
            memory=memory,
            evidence=evidence,
            plan=plan,
            activity=activity,
        )
