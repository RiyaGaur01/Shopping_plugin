"""Offline service contract test. No DB fixture, network, OAuth or model usage."""
import sys
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))
from app.schemas.mail import MailItem, MailToolResult, MailSkillRequest
from app.services.mail_skill_service import MailSkillService
from app.services.mail_writer import configured_writer


class DB:
    def merge(self, obj): return obj
    def commit(self): pass
    def add(self, obj): pass


class Mail:
    def __init__(self): self.calls = []
    def execute(self, db, user, request):
        self.calls.append(request)
        if request.tool == "read_email_thread":
            return MailToolResult(receipt_id="synthetic-read",tool=request.tool,status="observed",thread_id="t1",emails=(MailItem(message_id="m1",thread_id="t1",sender="robot@example.com",reply_to="project@example.com",subject="Project",body_text="Synthetic update"),),message="Observed")
        if request.tool == "read_draft":
            return MailToolResult(receipt_id="synthetic-draft",tool=request.tool,status="observed",draft_message_id="dm1",emails=(MailItem(message_id="dm1",thread_id="t1",body_text="Original unsent body"),),message="Observed")
        assert request.tool in {"create_draft", "update_draft"}
        return MailToolResult(receipt_id="synthetic-write",tool=request.tool,status="created",draft_id="d1",draft_message_id="dm1",thread_id="t1",recipient=request.to[0],subject=request.subject,draft_preview=request.body,message="Saved")


def test_contextual_writer_updates_same_draft_and_preserves_reply_to():
    calls = []
    def writer(instruction, thread, prior):
        calls.append((instruction,thread.emails[0].body_text,prior))
        return "Thank you for the project update." if not prior else "Thank you."
    mail = Mail()
    skill = MailSkillService(mail, writer=writer)
    context=SimpleNamespace(version=1,pending_reply=None,recent_items=[{"thread_id":"t1","sender":"old@example.com","subject":"Project","selected":True}])
    first=skill._draft_reply(DB(),uuid4(),MailSkillRequest(request_id="new",message="Draft a reply to this"),"hash",context,"Draft a reply to this")
    assert first.result.draft_preview == "Thank you for the project update."
    assert first.result.recipient == "project@example.com"
    second=skill._draft_reply(DB(),uuid4(),MailSkillRequest(request_id="edit",message="Shorter"),"hash",context,"Shorter")
    assert second.result.draft_id == first.result.draft_id
    assert calls[-1][2] == "Original unsent body"
    assert [c.tool for c in mail.calls].count("create_draft") == 1
    assert [c.tool for c in mail.calls].count("update_draft") == 1


def test_writer_failure_never_saves_or_falls_back_to_fake_success():
    from app.services.mail_service import MailError
    def fail(*args): raise MailError("MAIL_WRITING_UNAVAILABLE")
    mail=Mail()
    context=SimpleNamespace(version=1,pending_reply=None,recent_items=[{"thread_id":"t1","selected":True}])
    with pytest.raises(MailError):
        MailSkillService(mail,writer=fail)._draft_reply(DB(),uuid4(),MailSkillRequest(request_id="fail",message="Draft a reply"),"hash",context,"Draft a reply")
    assert [c.tool for c in mail.calls] == ["read_email_thread"]


def test_hosted_mail_context_requires_separate_opt_in():
    assert configured_writer(SimpleNamespace(AI_MAIL_WRITING_ENABLED=False)) is None


@pytest.mark.parametrize('phrase', ['Open the 5th mail', 'Read the fifth mail', 'paanchvi mail kholo'])
def test_fifth_mail_uses_authoritative_order(phrase):
    skill=MailSkillService(Mail())
    context=SimpleNamespace(recent_items=[{'thread_id':f't{i}'} for i in range(1,6)])
    assert skill._selected(context,phrase)['thread_id']=='t5'
    context.recent_items=context.recent_items[:3]
    from app.services.mail_service import MailError
    with pytest.raises(MailError,match='OUT_OF_RANGE'): skill._selected(context,phrase)


def test_named_references_require_one_observed_match():
    from app.services.mail_service import MailError
    skill=MailSkillService(Mail())
    context=SimpleNamespace(recent_items=[{'thread_id':'t1','sender':'Alex Doe <alex@example.com>','subject':'Workshop agenda'}, {'thread_id':'t2','sender':'Kim <kim@example.com>','subject':'Schedule'}])
    assert skill._selected(context,'Open Alex Doe mail')['thread_id']=='t1'
    assert skill._selected(context,'Read Workshop agenda')['thread_id']=='t1'
    with pytest.raises(MailError): skill._selected(context,'Open Morgan mail')
