from typing import Annotated, Literal

from pydantic import Field, field_validator

from app.schemas.common import BaseSchema

ToolName = Literal["list_recent_emails", "search_emails", "read_email_thread", "read_draft", "create_draft", "update_draft"]


class MailToolRequest(BaseSchema):
    tool: ToolName
    query: Annotated[str | None, Field(default=None, max_length=500)] = None
    thread_id: Annotated[str | None, Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,255}$")] = None
    to: tuple[Annotated[str, Field(max_length=320)], ...] = Field(default=(), max_length=20)
    subject: Annotated[str | None, Field(default=None, max_length=998)] = None
    body: Annotated[str | None, Field(default=None, max_length=20_000)] = None
    limit: Annotated[int | None, Field(default=None, ge=1, le=20)] = None
    draft_id: Annotated[str | None, Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,255}$")] = None

    @field_validator("to")
    @classmethod
    def recipients(cls, value):
        import re
        if len(value) != len(set(item.casefold() for item in value)) or any(not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", item) for item in value):
            raise ValueError("Recipients must be distinct valid email addresses")
        return value

    def model_post_init(self, __context):
        # Gmail permits a new unsent draft with no recipient yet. Replies and
        # updates still require a verified address.
        required = {"list_recent_emails": (), "search_emails": ("query",), "read_email_thread": ("thread_id",), "read_draft": ("draft_id",), "create_draft": ("subject", "body"), "update_draft": ("draft_id", "subject", "body")}[self.tool]
        if any(not getattr(self, key) for key in required):
            raise ValueError("Tool request is incomplete")


class MailItem(BaseSchema):
    message_id: str
    thread_id: str
    sender: str | None = None
    reply_to: str | None = None
    subject: str | None = None
    received_at: str | None = None
    snippet: str | None = None
    body_text: str | None = None


class MailToolResult(BaseSchema):
    receipt_id: str
    tool: ToolName
    status: Literal["observed", "created"]
    emails: tuple[MailItem, ...] = ()
    thread_id: str | None = None
    draft_id: str | None = None
    # Gmail exposes a draft resource ID and a distinct underlying message ID.
    # The browser adapter receives both and must never treat either as a URL
    # compose token.
    draft_message_id: str | None = None
    recipient: str | None = None
    subject: str | None = None
    # The caller's explicitly requested draft text is returned only in the
    # immediate response for review, then redacted from durable replay data.
    draft_preview: Annotated[str | None, Field(default=None, max_length=20_000)] = None
    # Produced only from an observed selected thread.  It is not retained in
    # MailSkillEvent replays, which are intentionally metadata-only.
    summary: Annotated[str | None, Field(default=None, max_length=2000)] = None
    message: str


class MailSkillRequest(BaseSchema):
    request_id: Annotated[str, Field(pattern=r"^[A-Za-z0-9_.:-]{1,100}$")]
    message: Annotated[str, Field(min_length=1, max_length=2000)]
    expected_version: Annotated[int, Field(ge=0)] | None = None
    compose_id: Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{16,80}$")] | None = None
    compose_browser_verified: bool = False


class MailActivity(BaseSchema):
    kind: Literal["intent", "needs_input", "tool_executed", "receipt", "cancelled", "error"]
    detail: Annotated[str, Field(max_length=300)]


class MailComposePreview(BaseSchema):
    compose_id: Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{16,80}$")]
    recipient_name: Annotated[str | None, Field(default=None, max_length=160)] = None
    recipient: Annotated[str | None, Field(default=None, max_length=320)] = None
    subject: Annotated[str, Field(min_length=1, max_length=998)]
    body: Annotated[str, Field(min_length=1, max_length=4000)]
    action: Literal["compose", "recipient", "update"]


class MailSkillReply(BaseSchema):
    version: int
    status: Literal["completed", "needs_input", "cancelled", "error"]
    message: Annotated[str, Field(max_length=1000)]
    result: MailToolResult | None = None
    compose_preview: MailComposePreview | None = None
    activity: tuple[MailActivity, ...] = ()
