import asyncio
import json

import pytest

from shopping_ai import (
    AIConfig,
    Conversation,
    ConversationTurn,
    Orchestrator,
    Principal,
    ShoppingAI,
)
from shopping_ai.brain import BrainReasoningInput
from shopping_ai.intents import Requirements
from shopping_ai.market import Store
from shopping_ai.providers.base import ProviderError
from shopping_ai.providers.chat import BRAIN_PROMPT, ChatProvider, ChatSettings

httpx = pytest.importorskip("httpx")


@pytest.mark.parametrize(
    "endpoint",
    [
        "http://example.test:11434/v1/chat/completions",
        "http://127.0.0.1:8080/v1/chat/completions",
        "https://127.0.0.1:11434/v1/chat/completions",
        "http://127.0.0.1:11434/api/chat",
        "http://127.0.0.1:11434/v1/chat/completions?redirect=1",
        "http://user:pass@127.0.0.1:11434/v1/chat/completions",
        "http://127.0.0.1.attacker.test:11434/v1/chat/completions",
    ],
)
def test_local_transport_rejects_non_ollama_targets(endpoint):
    with pytest.raises(ValueError, match="loopback Ollama"):
        ChatSettings(local_only=True, endpoint=endpoint, model="local-model")


def test_local_ollama_transport_never_sends_cloud_key_and_uses_max_tokens():
    endpoint = "http://127.0.0.1:11434/v1/chat/completions"
    with pytest.raises(ValueError, match="cloud credentials"):
        ChatSettings(local_only=True, endpoint=endpoint, model="local", api_key="secret")
    with pytest.raises(ValueError, match="HTTPS"):
        ChatSettings(endpoint=endpoint, model="local")
    calls = []

    def handler(request):
        calls.append(request)
        assert "authorization" not in request.headers
        assert str(request.url) == endpoint
        body = json.loads(request.content)
        assert body["max_tokens"] == 1000
        assert "max_completion_tokens" not in body
        assert body["temperature"] == 0 and body["reasoning_effort"] == "none"
        assert body["response_format"]["type"] == "json_schema"
        assert body["response_format"]["json_schema"]["name"] == "Meaning"
        assert body["response_format"]["json_schema"]["strict"] is True
        return httpx.Response(200, json=completion({"intent": "greeting"}))

    async def scenario():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            settings = ChatSettings(
                local_only=True, endpoint=endpoint, model="local", token_parameter="max_tokens"
            )
            async with ChatProvider(settings, client=client) as model:
                assert (await model.interpret("hello", None)).intent == "greeting"

    asyncio.run(scenario())
    assert len(calls) == 1


def settings(**updates):
    return ChatSettings.model_validate(
        dict(
            endpoint="https://model.example/v1/chat/completions",
            model="chosen-model",
            api_key="test-secret",
        )
        | updates
    )


def completion(value, **updates):
    return {
        "choices": [
            dict(
                finish_reason="stop",
                message={"content": json.dumps(value)},
            )
            | updates
        ]
    }


def test_brain_planning_uses_a_bounded_schema_without_owner_or_credentials():
    calls = []

    def handler(request):
        body = json.loads(request.content)
        calls.append(body)
        assert body["response_format"] == {"type": "json_object"}
        assert "BrainModelOutput" in body["messages"][0]["content"]
        data = json.loads(body["messages"][1]["content"])
        assert data["message"] == "Show the best options"
        assert "owner_id" not in data and "session_id" not in data
        assert data["available_capabilities"] == ["market_research", "verified_ranking"]
        return httpx.Response(
            200,
            json=completion(
                {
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
                                "completion_condition": "Observed store receipts are returned",
                            }
                        ],
                    },
                }
            ),
        )

    async def scenario():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            model = ChatProvider(settings(), client=client)
            reply = await model.plan_brain(
                BrainReasoningInput(
                    conversation_version=4,
                    message="Show the best options",
                    confirmed=Requirements(category="lehenga-choli", budget="3000"),
                    available_capabilities=("market_research", "verified_ranking"),
                    research_authorized=True,
                )
            )
            assert reply.next_action == "propose_research"
            assert reply.plan.steps[0].kind == "research_market"

    asyncio.run(scenario())
    assert len(calls) == 1


def test_brain_prompt_delegates_historical_ambiguities_to_deterministic_validation():
    """Prompt rules must not invite the model to replace durable constraints."""
    expected_rules = (
        "shaadi/shadi with a two-piece outfit",
        "multiple competing budget amounts",
        "requested budget conflicts with confirmed budget",
        "corrects a confirmed non-budget preference such as colour",
    )

    assert all(rule in BRAIN_PROMPT for rule in expected_rules)


def test_brain_diagnostic_usage_is_aggregate_metadata_not_prompt_or_credentials():
    def handler(request):
        payload = completion({"intent": "unknown", "next_action": "none"})
        payload["usage"] = {"prompt_tokens": 111, "completion_tokens": 22, "total_tokens": 133}
        return httpx.Response(200, json=payload)

    async def scenario():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            model = ChatProvider(settings(), client=client)
            _, usage = await model.plan_brain_with_usage(
                BrainReasoningInput(
                    conversation_version=1,
                    message="health probe",
                    confirmed=Requirements(),
                )
            )
            assert usage.prompt_tokens == 111
            assert usage.completion_tokens == 22
            assert usage.total_tokens == 133
            assert usage.request_chars > 0 and usage.max_output_tokens == 1000
            assert "test-secret" not in usage.model_dump_json()

    asyncio.run(scenario())


@pytest.mark.parametrize(
    "value",
    [
        {"intent": "research", "next_action": "propose_research", "plan": {"status": "idle"}},
        {
            "intent": "research",
            "next_action": "propose_research",
            "plan": {
                "status": "proposed",
                "goal": "research shopping options",
                "steps": [
                    {
                        "step_id": "run-browser",
                        "kind": "research_market",
                        "tool_requirement": "market_research",
                        "completion_condition": "Claimed success",
                        "fabricated_offer": "INR 1",
                    }
                ],
            },
        },
    ],
)
def test_brain_planning_rejects_malformed_or_adversarial_model_output(value):
    async def scenario():
        transport = httpx.MockTransport(lambda _: httpx.Response(200, json=completion(value)))
        async with httpx.AsyncClient(transport=transport) as client:
            model = ChatProvider(settings(), client=client)
            with pytest.raises(ProviderError, match="BRAIN_SCHEMA_REJECTION") as caught:
                await model.plan_brain(
                    BrainReasoningInput(
                        conversation_version=1,
                        message="Show options",
                        confirmed=Requirements(category="clothing", budget="3000"),
                        available_capabilities=("market_research",),
                        research_authorized=True,
                    )
                )
            assert caught.value.category == "brain_schema_rejection"

    asyncio.run(scenario())


def test_social_generation_filters_history_and_requires_hindi_script():
    calls = []

    def handler(request):
        body = json.loads(request.content)
        data = json.loads(body["messages"][1]["content"])
        calls.append(data)
        assert data["kind"] == "wellbeing_answer"
        assert data["previous_social_remarks"] == ["hello"]
        return httpx.Response(200, json=completion({"text": "I am fine, thank you!"}))

    async def check():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            model = ChatProvider(settings(), client=client)
            with pytest.raises(ProviderError, match="SOCIAL_LANGUAGE_MISMATCH"):
                await model.converse(
                    "main theek hoon", "hi-Latn", ("hello", "Puma private shopping details")
                )

    asyncio.run(check())
    assert len(calls) == 1


def test_real_transport_contract_wires_natural_dialogue_to_confirmed_search(now):
    calls = []

    def handler(request):
        body = json.loads(request.content)
        calls.append(body)
        assert request.headers["authorization"] == "Bearer test-secret"
        assert body["model"] == "chosen-model"
        assert body["response_format"] == {"type": "json_object"}
        data = json.loads(body["messages"][1]["content"])
        assert "owner_id" not in data and "session_id" not in data
        if "BrainModelOutput" in body["messages"][0]["content"]:
            value = {"next_action": "none"}
        elif "previous" in data:
            value = dict(
                brand="Example",
                model="Phone One",
                attributes={"storage": "128GB"},
                condition="new",
                postcode="201001",
            )
        else:
            value = {"intent": "market_search"}
        return httpx.Response(200, json=completion(value))

    async def scenario():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            async with ChatProvider(settings(), client=client) as model:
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
                    Orchestrator(ShoppingAI(model, clock=lambda: now)),
                    interpreter=model,
                    detail_interpreter=model,
                    stores=stores,
                )
                principal = Principal(owner_id="user", session_id="session")
                state = conversation.start(principal).state
                reply = await conversation.respond(
                    state,
                    principal,
                    ConversationTurn(
                        request_id="first",
                        message="search websites new Example Phone One 128GB 201001",
                    ),
                    expected_version=state.version,
                )
                assert reply.state.market_draft.missing is None and not reply.search_tasks
                confirmed = await conversation.respond(
                    reply.state,
                    principal,
                    ConversationTurn(
                        request_id="confirm",
                        message="confirm",
                    ),
                    expected_version=reply.state.version,
                )
                # Literal shopping intake and detail extraction stay local;
                # only the bounded Brain plan uses the chat transport here.
                assert len(confirmed.search_tasks) == 2 and len(calls) == 1
            assert not client.is_closed  # injected transport belongs to caller

    asyncio.run(scenario())


@pytest.mark.parametrize(
    "status,code,category,retryable",
    [
        (401, "MODEL_AUTH_ERROR", "authentication_or_permission", False),
        (403, "MODEL_AUTH_ERROR", "authentication_or_permission", False),
        (429, "MODEL_RATE_LIMIT", "rate_limit_or_quota", True),
        (500, "MODEL_PROVIDER_FAILURE", "provider_failure", True),
        (302, "MODEL_API_ERROR", "unexpected_provider_response", False),
        (400, "MODEL_PROVIDER_INCOMPATIBLE", "provider_incompatibility", False),
    ],
)
def test_errors_are_redacted_without_retry_or_redirect(status, code, category, retryable):
    calls = []

    def handler(request):
        calls.append(request)
        return httpx.Response(
            status, text="SECRET failure", headers={"Location": "https://evil.example"}
        )

    async def scenario():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            model = ChatProvider(settings(), client=client)
            with pytest.raises(ProviderError) as caught:
                await model.interpret("hi", None)
            assert caught.value.code == code and caught.value.category == category
            assert caught.value.http_status == status and caught.value.retryable is retryable
            assert "SECRET" not in str(caught.value) and len(calls) == 1

    asyncio.run(scenario())


def test_rate_limit_preserves_only_safe_status_and_retry_after_metadata():
    def handler(_request):
        return httpx.Response(429, text="quota secret", headers={"Retry-After": "12"})

    async def scenario():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            with pytest.raises(ProviderError) as caught:
                await ChatProvider(settings(), client=client).plan_brain(
                    BrainReasoningInput(
                        conversation_version=1, message="options", confirmed=Requirements()
                    )
                )
            assert caught.value.code == "MODEL_RATE_LIMIT"
            assert caught.value.category == "rate_limit_or_quota"
            assert caught.value.http_status == 429
            assert caught.value.retry_after_seconds == 12
            assert "secret" not in str(caught.value)

    asyncio.run(scenario())


def test_invalid_json_schema_rejection_and_truncation_remain_distinct():
    payloads = [
        (completion({}, message={"content": "not json"}), "MODEL_INVALID_JSON", "invalid_json", ()),
        (
            completion({"next_action": "none", "missing": ["not_a_constraint"]}),
            "BRAIN_SCHEMA_REJECTION",
            "brain_schema_rejection",
            ("missing.0",),
        ),
        (
            completion({"next_action": "none"}, finish_reason="length"),
            "MODEL_OUTPUT_TRUNCATED",
            "truncated_output",
            (),
        ),
    ]

    async def scenario():
        for payload, code, category, paths in payloads:
            transport = httpx.MockTransport(
                lambda _request, value=payload: httpx.Response(200, json=value)
            )
            async with httpx.AsyncClient(transport=transport) as client:
                with pytest.raises(ProviderError) as caught:
                    await ChatProvider(settings(), client=client).plan_brain(
                        BrainReasoningInput(
                            conversation_version=1, message="options", confirmed=Requirements()
                        )
                    )
                assert caught.value.code == code and caught.value.category == category
                assert caught.value.validation_paths == paths

    asyncio.run(scenario())


def test_timeout_is_not_relabelled_as_invalid_json():
    async def handler(_request):
        await asyncio.sleep(0.05)
        return httpx.Response(200, json=completion({"next_action": "none"}))

    async def scenario():
        config = AIConfig(timeout_seconds=0.01)
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            with pytest.raises(ProviderError) as caught:
                await ChatProvider(settings(), config, client=client).plan_brain(
                    BrainReasoningInput(
                        conversation_version=1, message="options", confirmed=Requirements()
                    )
                )
            assert caught.value.code == "MODEL_TIMEOUT"
            assert caught.value.category == "timeout_or_network"

    asyncio.run(scenario())


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"choices": []},
        completion({"intent": "made_up"}),
        completion({"intent": "greeting"}, finish_reason="length"),
        completion({}, message={"refusal": "no", "content": "{}"}),
        completion({}, message={"tool_calls": [{"name": "execute"}], "content": "{}"}),
        completion({}, message={"content": "not JSON"}),
        completion({}, message={"content": []}),
    ],
)
def test_malformed_truncated_and_unexpected_outputs_fail_closed(payload):
    async def scenario():
        transport = httpx.MockTransport(lambda _: httpx.Response(200, json=payload))
        async with httpx.AsyncClient(transport=transport) as client:
            with pytest.raises(ProviderError):
                await ChatProvider(settings(), client=client).interpret("hello", None)

    asyncio.run(scenario())


def test_response_and_context_limits_are_bounded():
    async def scenario():
        transport = httpx.MockTransport(lambda _: httpx.Response(200, content=b"x" * 65537))
        async with httpx.AsyncClient(transport=transport) as client:
            model = ChatProvider(settings(), client=client)
            with pytest.raises(ProviderError, match="MODEL_RESPONSE_TOO_LARGE"):
                await model.interpret("hi", None)
            with pytest.raises(ProviderError, match="CHAT_CONTEXT_LIMIT"):
                await model.interpret("x" * 100001, None)
            await model.aclose()
            with pytest.raises(ProviderError, match="CHAT_PROVIDER_CLOSED"):
                await model.interpret("hi", None)

    asyncio.run(scenario())


@pytest.mark.parametrize(
    "endpoint",
    [
        "http://model.example/v1/chat/completions",
        "https://key@model.example/v1/chat/completions",
        "https://model.example/v1/chat/completions?key=secret",
        "https://model.example/other",
    ],
)
def test_endpoint_requires_explicit_trusted_https_configuration(endpoint):
    with pytest.raises(ValueError):
        settings(endpoint=endpoint)
    assert "test-secret" not in repr(settings())
    assert "api_key" not in settings().model_dump()


def test_reasoning_environment_aliases_keep_existing_chat_configuration_compatible(monkeypatch):
    monkeypatch.setenv("AI_REASONING_ENDPOINT", "https://reasoner.example/v1/chat/completions")
    monkeypatch.setenv("AI_REASONING_MODEL", "reasoning-model")
    monkeypatch.setenv("AI_REASONING_API_KEY", "reasoning-secret")
    monkeypatch.setenv("AI_CHAT_ENDPOINT", "https://ignored.example/v1/chat/completions")

    configured = ChatSettings.from_env()

    assert configured.endpoint == "https://reasoner.example/v1/chat/completions"
    assert configured.model == "reasoning-model"
    assert configured.api_key.get_secret_value() == "reasoning-secret"
    assert "reasoning-secret" not in repr(configured)


def test_provider_failure_returns_safe_conversation_reply(now):
    async def scenario():
        transport = httpx.MockTransport(lambda _: httpx.Response(401, text="secret"))
        async with httpx.AsyncClient(transport=transport) as client:
            model = ChatProvider(settings(), client=client)
            conversation = Conversation(Orchestrator(ShoppingAI(model)), interpreter=model)
            principal = Principal(owner_id="owner", session_id="session")
            state = conversation.start(principal).state
            reply = await conversation.respond(
                state,
                principal,
                ConversationTurn(request_id="one", message="hi"),
                expected_version=state.version,
            )
            assert reply.status == "chat" and "secret" not in reply.model_dump_json()
            assert reply.action is None and not reply.search_tasks

    asyncio.run(scenario())


@pytest.mark.parametrize(
    "fact_id,expected", [("snap_1.price", "answered"), ("invented.price", "blocked")]
)
def test_provider_decision_still_passes_engine_grounding(ai_request, now, fact_id, expected):
    async def scenario():
        transport = httpx.MockTransport(
            lambda _: httpx.Response(
                200,
                json=completion(
                    {
                        "kind": "answer",
                        "fact_ids": [fact_id],
                    }
                ),
            )
        )
        async with httpx.AsyncClient(transport=transport) as client:
            model = ChatProvider(settings(), AIConfig(), client=client)
            response = await ShoppingAI(model, clock=lambda: now).decide(ai_request)
            assert response.status == expected and response.tool is None

    asyncio.run(scenario())


def test_navigation_role_uses_its_own_structured_prompt_and_no_dom_context():
    from shopping_ai.navigation import BrowserPlanRequest

    calls = []

    def handler(request):
        body = json.loads(request.content)
        calls.append(body)
        assert body["model"] == "navigation-role-model"
        assert "read-only browser navigation" in body["messages"][0]["content"]
        assert "ModelDecision" not in body["messages"][0]["content"]
        assert set(json.loads(body["messages"][1]["content"])) == {
            "message",
            "current_site",
            "allowed_tab_ids",
        }
        return httpx.Response(
            200,
            json=completion(
                {
                    "status": "ready",
                    "steps": [{"kind": "search", "site": "amazon", "query": "headphones"}],
                }
            ),
        )

    async def scenario():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            async with ChatProvider(
                settings(), client=client, navigation_model="navigation-role-model"
            ) as model:
                plan = await model.plan_navigation(
                    BrowserPlanRequest(message="search headphones on amazon")
                )
                assert plan.status == "ready" and plan.steps[0].kind == "search"

    asyncio.run(scenario())
    assert len(calls) == 1
