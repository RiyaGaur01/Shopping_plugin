"""Opt-in adapter using the existing provider. No retries, prompts or body logs."""
import asyncio
from app.ai.runtime import reasoning_chat_settings
from shopping_ai.config import AIConfig
from shopping_ai.providers.chat import ChatProvider
from shopping_ai.mail_writing import MailWritingRequest
from app.services.mail_service import MailError


def configured_writer(settings):
    if not settings.AI_MAIL_WRITING_ENABLED or settings.AI_RUNTIME_PROVIDER != "chat":
        return None

    def write(instruction, thread, prior):
        request = MailWritingRequest(
            instruction=instruction[:2000],
            observed_subject=(thread.emails[-1].subject or "")[:1000] if thread.emails else "",
            observed_text="\n".join((m.body_text or m.snippet or "") for m in thread.emails[-3:])[:6000],
            existing_draft=(prior or "")[:6000],
        )
        async def generate():
            async with ChatProvider(reasoning_chat_settings(settings), AIConfig(
                timeout_seconds=settings.AI_CORE_TIMEOUT_SECONDS, max_output_tokens=1000,
                max_concurrent_calls=1,
            )) as provider:
                return (await provider.write_mail(request)).body
        try:
            return asyncio.run(generate())
        except Exception:
            raise MailError("MAIL_WRITING_UNAVAILABLE") from None
    return write
