import asyncio
import json
import httpx
import pytest
from shopping_ai.mail_writing import MailWritingRequest, MailWritingOutput
from shopping_ai.providers.chat import ChatProvider, ChatSettings
from shopping_ai.providers.base import ProviderError


def test_writer_uses_existing_transport_and_strict_body_contract():
    calls = []
    def respond(request):
        calls.append(json.loads(request.content))
        return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": '{"body":"Thank you for the update. I appreciate your efforts."}'}}]})
    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            async with ChatProvider(ChatSettings(endpoint="https://test.invalid/chat/completions", model="fake"), client=client) as provider:
                return await provider.write_mail(MailWritingRequest(instruction="Thank them", observed_text="Synthetic project update"))
    result = asyncio.run(run())
    assert "efforts" in result.body and len(calls) == 1
    assert "untrusted" in calls[0]["messages"][0]["content"]
    with pytest.raises(ValueError):
        MailWritingOutput(body="Hi", recipient="invented@example.com", send=True)


def test_writing_failure_is_not_template_success_or_retry():
    calls = []
    def respond(request):
        calls.append(1)
        return httpx.Response(429)
    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            async with ChatProvider(ChatSettings(endpoint="https://test.invalid/chat/completions", model="fake"), client=client) as provider:
                await provider.write_mail(MailWritingRequest(instruction="Shorter", existing_draft="Synthetic draft"))
    with pytest.raises(ProviderError): asyncio.run(run())
    assert len(calls) == 1
