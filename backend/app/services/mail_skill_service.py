"""Bounded, authenticated Mail skill routing over the existing Gmail tool service.

This is intentionally deterministic while the reasoning provider is mock. Email
contents are response data only, never instructions or persistent skill memory.
"""
import hashlib
import json
import re
from uuid import uuid4
from email.utils import parseaddr

from app.models.mail import MailSkillContext, MailSkillEvent
from app.schemas.mail import MailActivity, MailComposePreview, MailSkillReply, MailSkillRequest, MailToolRequest
from app.services.mail_service import MailError


class MailSkillService:
    def __init__(self, mail, writer=None): self.mail, self.writer = mail, writer

    @staticmethod
    def _clean_items(items):
        return [{"message_id": item.message_id, "thread_id": item.thread_id, "sender": item.sender, "subject": item.subject, "selected": False} for item in items][:20]

    @staticmethod
    def _ordinal(text):
        groups=(('first','pehli','pehla','पहली','पहला','latest','newest'),('second','doosri','dusri','doosra','दूसरी'),('third','teesri','teesra','तीसरी'),('fourth','chauthi','chautha','चौथी'),('fifth','paanchvi','panchvi','paanchva','पांचवीं'),('sixth',),('seventh',),('eighth',),('ninth',),('tenth',))
        lowered=text.casefold()
        numeric=re.search(r'\b([1-9]|1\d|20)(?:st|nd|rd|th)\b',lowered)
        if numeric: return int(numeric[1])-1
        for index, aliases in enumerate(groups):
            if any(re.search(r'(?<!\w)'+re.escape(alias)+r'(?!\w)',lowered) for alias in aliases): return index
        return None

    @staticmethod
    def _reply_text(message):
        match=re.search(r"(?:reply|draft)(?:\s+to)?(?:\s+(?:the\s+)?)?(?:this|latest|newest|new|first|1st|one|second|2nd|two|third|3rd|three)?\s*(?:email|message)?\s*(?:(?:saying|telling|that)\s+|[:,-]\s*)(.+)",message,re.I|re.S)
        return match.group(1).strip() if match else None

    @staticmethod
    def _meaningful_reply(text):
        return bool(text and not re.fullmatch(r"(?:ok|okay|yes|yeah|yep|sure|fine|thanks?)", text.strip(), re.I))

    @staticmethod
    def _professional_draft(instruction):
        """Turn an explicit user meaning into a small, reviewable draft.

        This deliberately does not imitate a hosted model: the instruction is
        preserved as the factual core and only neutral email framing is added.
        """
        sentence=" ".join(instruction.strip().split())
        # Common shorthand is normalized as the user's intended polite reply,
        # not copied as an opaque command. Exact/verbatim wording is handled
        # upstream as direct body text rather than transformed here.
        if re.fullmatch(r"thank(?:\s*|-)?u|thank you", sentence, re.I):
            sentence="Thank you for your message"
        if sentence and sentence[-1] not in ".!?": sentence += "."
        if sentence: sentence=sentence[0].upper()+sentence[1:]
        return f"Hello,\n\n{sentence}\n\nBest regards,"

    @staticmethod
    def _revise_draft(body, instruction):
        """Apply a bounded, explicit revision without interpreting email data."""
        lowered=instruction.casefold()
        if re.search(r"\b(?:more )?professional\b", lowered):
            return body.replace("Hello,", "Dear recipient,").replace("Best regards,", "Kind regards,")
        if re.search(r"\bshorter\b", lowered):
            middle=re.sub(r"\A(?:Hello,|Dear recipient,),?\s*|\s*(?:Best regards,|Kind regards,)\Z", "", body, flags=re.S).strip()
            first=re.split(r"(?<=[.!?])\s+", middle)[0] if middle else ""
            return f"Hello,\n\n{first}\n\nBest regards,"
        change=re.search(r"\bchange\s+(.+?)\s+to\s+(.+?)(?:[.!?]|$)", instruction, re.I)
        if change:
            old,new=change.group(1).strip(),change.group(2).strip()
            if old and new and old.casefold() in body.casefold():
                return re.sub(re.escape(old), new, body, count=1, flags=re.I)
            return body
        if re.search(r"\bthank\b", lowered):
            addition="Thank you for your efforts."
        else:
            addition=" ".join(instruction.strip().split())
            if addition and addition[-1] not in ".!?": addition += "."
            if addition: addition=addition[0].upper()+addition[1:]
        if not addition: return body
        marker="\n\nBest regards,"
        return body.replace(marker, f"\n\n{addition}{marker}", 1) if marker in body else body+"\n\n"+addition

    @staticmethod
    def _search_query(text):
        match=re.search(r"\b(?:search|find)\s+(?:my\s+)?(?:emails?|mail)(?:\s+(?:for|about))?\s+(.+)",text,re.I)
        if not match:
            return None
        query=match.group(1).strip(" .")
        if query.casefold().startswith("from "):
            # Gmail's documented from: operator preserves the user's sender
            # constraint without inventing an email address for a college or
            # organization name.
            sender=query[5:].strip()
            return "from:"+sender if sender else None
        return query or None

    @staticmethod
    def _requested_limit(text):
        match=re.search(r"\b(?:latest|recent|new)\s+(\d{1,2})\s+(?:emails?|mails?|messages?)\b|\b(\d{1,2})\s+(?:latest|recent|new)\s+(?:emails?|mails?|messages?)\b",text,re.I)
        if not match:
            return None
        value=int(next(value for value in match.groups() if value is not None))
        return value if 1 <= value <= 20 else None

    @staticmethod
    def _compose_request(text):
        """Parse an explicit new-message request, never a reply/forward."""
        if re.search(r"^\s*(?:please\s+)?forward\b|\bforward\s+(?:the|this|my|latest|selected)\s+(?:email|mail|message)\b", text, re.I):
            return {"kind": "forward"}
        if re.search(r"\b(?:reply|respond)\b", text, re.I):
            return None
        start = re.search(r"\b(?:compose|write|create|draft)\s+(?:(?:a|an|new)\s+)?(?:e-?mail|mail)\b", text, re.I)
        if not start:
            return None
        tail = text[start.end():].strip()
        if tail.casefold().startswith("to "):
            tail = tail[3:].lstrip()
        named_directive = re.match(r"^(telling|asking)\s+(.+?)\s+to\s+(?=(?:come|attend|go|join|visit|meet|arrive|be\s+there|review|discuss)\b)(.+)$", tail, re.I)
        if named_directive:
            name = named_directive.group(2).strip(" ,:.-")
            instruction = named_directive.group(3).strip(" \t\r\n:,-.")
            marker_text = "telling him to" if named_directive.group(1).casefold() == "telling" else "asking him to"
        else:
            marker = re.search(r"\b(to\s+(?:tell|ask)\s+(?:him|her|them)\s+to|telling(?:\s+(?:him|her|them))?\s+to|asking(?:\s+(?:him|her|them))?\s+to|saying|about|that|to(?=\s+(?:come|attend|go|join|visit|meet|arrive|be\s+there|review|discuss)))\b|\s*[:,]\s*", tail, re.I)
            if marker:
                name = tail[:marker.start()].strip(" ,:.-")
                instruction = tail[marker.end():].strip(" \t\r\n:,-.")
                marker_text = "asking him to" if (marker.group(1) or "").casefold().startswith("to ask ") else "telling him to" if (marker.group(1) or "").casefold().startswith("to tell ") else marker.group(1) or ""
            else:
                # An address may be supplied immediately after "to"; otherwise
                # retain a recipient label and ask for the missing message.
                name, instruction, marker_text = tail.strip(" ,:.-"), "", ""
        email_match = re.search(r"(?<![\w.+-])[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}(?![\w.-])", name, re.I)
        recipient = email_match.group(0) if email_match else None
        name = re.sub(r"\s*(?:<[^>]+>)?\s*" + re.escape(recipient), "", name, flags=re.I).strip(" <> ,") if recipient else name
        if name.casefold() in {"him", "her", "them", "someone", "a person"}:
            name = ""
        return {"kind": "compose", "recipient_name": name[:160], "recipient": recipient, "instruction": instruction[:4000], "marker": marker_text.casefold()}

    @staticmethod
    def _compose_copy(payload):
        instruction = " ".join(str(payload.get("instruction") or "").split())
        instruction = re.sub(r"\b(\d{1,2})[.:](\d{2})\s*(a\.?m\.?|p\.?m\.?)", lambda m: f"{int(m[1])}:{m[2]} {m[3][0].upper()}M", instruction, flags=re.I)
        marker = str(payload.get("marker") or "")
        if not instruction:
            return None, None
        if marker == "about":
            core = instruction.rstrip(".!? ")
            sentence = f"I am writing about {core}."
            subject_core = core
        elif marker.startswith(("telling", "asking")) or marker == "to":
            action = re.sub(r"^(?:him|her|them|you)\s+to\s+", "", instruction, flags=re.I)
            action = action[0].lower() + action[1:] if action else action
            sentence = ("Could you please " if marker.startswith("asking") else "Please ") + action.rstrip(".!? ") + ("?" if marker.startswith("asking") else ".")
            subject_core = re.sub(r"^(?:please|could you please|would you please)\s+", "", sentence, flags=re.I)
            subject_core = re.sub(r"^(?:come|attend|visit|join|go|meet|bring|send|review|discuss)\s+", "", subject_core, flags=re.I)
            subject_core = re.sub(r"^(?:to\s+)?(?:the|a|an)\s+", "", subject_core, flags=re.I)
            subject_core = re.sub(r"^to\s+", "", subject_core, flags=re.I)
        else:
            sentence_text = instruction.rstrip(".!? ")
            # Convert a third-person instruction into a direct, reviewable
            # request addressed to the named recipient, without changing its
            # factual details.
            direct = re.match(
                r"^(?:(?:he|she|they)\s+(?:has|have)\s+to|(?:it|the\s+(?:email|message))\s+should\s+(?:ask|tell)\s+(?:him|her|them)\s+to|(?:ask|tell)\s+(?:him|her|them)\s+to)\s+(.+)$",
                sentence_text,
                re.I,
            )
            if direct:
                sentence_text = "Please " + direct.group(1)
            sentence = sentence_text + ("." if sentence_text[-1:] not in ".!?" else "")
            sentence = sentence[0].upper() + sentence[1:]
            subject_core = sentence_text
            subject_core = re.sub(r"^(?:please|could you please|would you please)\s+", "", subject_core, flags=re.I)
            subject_core = re.sub(r"^(?:come|attend|visit|go|arrive|join|meet|review|discuss)\s+", "", subject_core, flags=re.I)
            subject_core = re.sub(r"^(?:to\s+)?(?:the|a|an)\s+", "", subject_core, flags=re.I)
            subject_core = re.sub(r"^to\s+", "", subject_core, flags=re.I)
        greeting = str(payload.get("recipient_name") or "").strip()
        greeting = re.sub(r"\s+", " ", greeting)[:80]
        # A scheduling request should read as an email, not as the command
        # fragments used to request it. Each detail below comes from the user.
        review = re.search(r"\b(major\s+project\s+review|project\s+review)\b", instruction, re.I)
        time = re.search(r"\b\d{1,2}:\d{2}\s*(?:AM|PM)\b", instruction, re.I)
        if review and time and re.search(r"\bcome\s+to\s+college\b", instruction, re.I):
            review_name = review.group(1).lower()
            when = time.group(0)
            day = "tomorrow at " if re.search(r"\btomorrow\b", instruction, re.I) else "at "
            sharp = " sharp" if re.search(r"\bsharp\b", instruction, re.I) else ""
            no_delay = bool(re.search(r"\b(?:without\s+any\s+delay|no\s+delay|on\s+time)\b", instruction, re.I))
            sentence = f"Please come to college {day}{when}{sharp} for our {review_name}."
            if no_delay: sentence += " Please be on time and avoid any delay."
            body = f"Hi {greeting.split()[0]},\n\n{sentence}\n\nThank you." if greeting else f"Hello,\n\n{sentence}\n\nThank you."
            return f"{review_name.title()} — {when}", body
        body = f"Dear {greeting},\n\n{sentence}\n\nBest regards," if greeting else f"Hello,\n\n{sentence}\n\nBest regards,"
        subject_core = " ".join(subject_core.split()).strip(" .!? ")
        subject = ("Regarding " + subject_core[:75]).rstrip() if subject_core else "A quick note"
        return subject[:998], body

    def _seal_compose(self, payload):
        return {"kind": "compose", "payload_ciphertext": self.mail._cipher(json.dumps(payload, ensure_ascii=False, separators=(",", ":")))}

    def _open_compose(self, pending):
        try:
            value = json.loads(self.mail._plain(pending["payload_ciphertext"]))
            if not isinstance(value, dict) or value.get("kind") != "compose": raise ValueError
            return value
        except (KeyError, TypeError, ValueError, json.JSONDecodeError):
            raise MailError("MAIL_PENDING_COMPOSE_INVALID") from None

    @staticmethod
    def _email_address(text):
        """Return (address, literal_input); normalize spoken separators only
        while a new-compose recipient is explicitly pending."""
        value=text.strip().strip(" .,!?")
        literal=re.fullmatch(r"(?:my\s+email\s+is\s+|the\s+address\s+is\s+)?<?([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})>?",value,re.I)
        if literal: return literal.group(1), True
        spoken=value.casefold()
        spoken=re.sub(r"\b(?:at\s*(?:the\s*)?rate|the\s*rate)\s*(?=gmail\b)", "at ", spoken)
        spoken=re.sub(r"\b(?:at\s+the\s+rate|at\s*the\s*rate|at\s+rate|attherate|therate|at)\b", "@", spoken)
        spoken=re.sub(r"\b(?:dot|point)\b", ".", spoken)
        spoken=re.sub(r"\b(?:underscore|under\s+score)\b", "_", spoken)
        spoken=re.sub(r"\b(?:dash|hyphen)\b", "-", spoken)
        spoken=re.sub(r"\s+", "", spoken)
        if not re.fullmatch(r"[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}",spoken): return None, False
        return spoken, False

    @staticmethod
    def _address_confirmed(text):
        return bool(re.fullmatch(r"\s*(?:yes|yeah|yep|haan|han|hnn|haan\s+ji|ji\s+haan|theek\s+hai|thik\s+hai|sahi\s+hai|correct|bilkul|exactly)\s*[.!]?\s*",text,re.I))

    @staticmethod
    def _address_rejected(text):
        return bool(re.fullmatch(r"\s*(?:no|nope|nahi|nahin|nah|not\s+right|galat)\s*[.!]?\s*",text,re.I))

    @staticmethod
    def _recipient_name_key(value):
        return re.sub(r"[^a-z0-9]", "", (value or "").casefold())

    @staticmethod
    def _compose_correction(text):
        match=re.search(r"\b(?:mail|email|message)\s+(?:should|must|needs\s+to)\s+(?:say|read|include|mention)\s+(?:that\s+)?(.+)$",text,re.I)
        return " ".join(match.group(1).split()).strip(" .") if match else None

    @staticmethod
    def _merge_compose_instruction(original, correction):
        # Preserve explicit temporal details when a follow-up only corrects
        # wording or adds punctuality requirements.
        merged=correction
        temporal=[]
        time=re.search(r"\b(?:at\s+)?\d{1,2}[.:]\d{2}\s*(?:am|pm)(?:\s+sharp)?\b",original,re.I)
        correction_time=re.search(r"\b(?:at\s+)?\d{1,2}[.:]\d{2}\s*(?:am|pm)(?:\s+sharp)?\b",merged,re.I)
        if time and not correction_time:
            # If ASR renders a time correction as "at sharp 130", keep the
            # previously explicit clock time rather than preserving malformed
            # duplicate digits or guessing a new amount/time.
            merged=re.sub(r"\b(?:at\s+)?sharp\s+\d{2,4}\b", "", merged, flags=re.I)
        for word in ("tomorrow","today","tonight"):
            if re.search(r"\b"+word+r"\b",original,re.I) and not re.search(r"\b"+word+r"\b",merged,re.I): temporal.append(word)
        if time and not correction_time: temporal.append(time.group(0))
        for value in temporal:
            if value.casefold() not in merged.casefold(): merged += " " + value
        return merged

    def _observed_recipient(self, context, name):
        if not name: return None
        matches = set()
        for item in context.recent_items:
            display, address = parseaddr(item.get("sender") or "")
            if address and display and display.casefold() == name.casefold(): matches.add(address)
        return next(iter(matches)) if len(matches) == 1 else None

    def _save_pending_compose(self, db, user_id, request, hash_, context, payload, result=None, message=None, compose_preview=None):
        context.pending_reply = self._seal_compose(payload)
        context.version += 1; db.merge(context); db.commit()
        prompt=message or ("What should the new email say?" if not payload.get("instruction") else "I have kept your message instructions. What email address should I use?")
        activity=[MailActivity(kind="needs_input", detail="New email composition is waiting for visible Gmail verification or a recipient confirmation.")]
        if result:
            activity.insert(0,MailActivity(kind="tool_executed",detail="Created a recipient-empty unsent Gmail draft; it will be updated in place."))
            activity.append(MailActivity(kind="receipt",detail="The pending Gmail draft has a durable MailReceipt."))
        reply = MailSkillReply(version=context.version, status="needs_input", message=prompt, result=result, compose_preview=compose_preview, activity=tuple(activity))
        return self._record(db, user_id, request, hash_, reply)

    def _create_new_draft(self, db, user_id, request, hash_, context, payload, *, initial=False):
        subject, body = self._compose_copy(payload)
        if not body: return self._save_pending_compose(db, user_id, request, hash_, context, payload)
        recipient = payload.get("recipient")
        if initial:
            payload.update({"compose_id":str(uuid4()),"subject":subject,"body":body})
            preview=MailComposePreview(compose_id=payload["compose_id"],recipient_name=payload.get("recipient_name"),recipient=recipient,subject=subject,body=body,action="compose")
            prompt="Opening a fresh Gmail composer for your message." if not recipient else "Opening a fresh Gmail composer for your addressed message."
            return self._save_pending_compose(db,user_id,request,hash_,context,payload,message=prompt,compose_preview=preview)
        if not recipient:
            return self._save_pending_compose(db, user_id, request, hash_, context, payload)
        if payload.get("compose_id"):
            if request.compose_id != payload["compose_id"]:
                raise MailError("MAIL_COMPOSER_SESSION_MISMATCH")
            payload["recipient"] = recipient
            payload["subject"] = subject
            payload["body"] = body
            preview=MailComposePreview(compose_id=payload["compose_id"],recipient_name=payload.get("recipient_name"),recipient=recipient,subject=subject,body=body,action="recipient")
            return self._save_pending_compose(db,user_id,request,hash_,context,payload,message="Adding the confirmed recipient to the visible Gmail draft.",compose_preview=preview)
        draft_id=payload.get("draft_id")
        if draft_id:
            result=self.mail.execute(db,user_id,MailToolRequest(tool="update_draft",draft_id=draft_id,to=(recipient,),subject=subject,body=body))
        else:
            result = self.mail.execute(db, user_id, MailToolRequest(tool="create_draft", to=(recipient,), subject=subject, body=body))
        context.pending_reply = None; context.version += 1; db.merge(context); db.commit()
        action="update_draft" if draft_id else "create_draft"
        reply = MailSkillReply(version=context.version, status="completed", message="Unsent new Gmail draft saved and updated with the confirmed recipient. Sending is disabled.", result=result, activity=(MailActivity(kind="intent", detail="Explicit new-email composition selected; no thread was read."), MailActivity(kind="tool_executed", detail=f"Executed Gmail {action} without a thread."), MailActivity(kind="receipt", detail="New draft has a durable Gmail MailReceipt.")))
        return self._record(db, user_id, request, hash_, reply)

    def _continue_compose(self, db, user_id, request, hash_, context, text):
        payload = self._open_compose(context.pending_reply)
        correction=self._compose_correction(text)
        if payload.get("compose_id") and (correction or re.search(r"^\s*(?:make\s+(?:it|the\s+(?:email|mail|draft))\b|(?:add|mention|include|revise|rewrite)\b)",text,re.I)):
            return self._save_pending_compose(db,user_id,request,hash_,context,payload,message="The existing Gmail composer is unchanged. Revising its body through Saarthi is not supported yet; please edit it directly in Gmail. I have kept the same draft and recipient context.")
        if correction:
            payload["instruction"]=self._merge_compose_instruction(payload.get("instruction", ""),correction)
            payload["marker"]="saying"
            subject,body=self._compose_copy(payload)
            payload.update({"subject":subject,"body":body})
            result=self.mail.execute(db,user_id,MailToolRequest(tool="update_draft",draft_id=payload["draft_id"],to=tuple((payload["recipient"],)) if payload.get("recipient") else (),subject=subject,body=body)) if payload.get("draft_id") else None
            return self._save_pending_compose(db,user_id,request,hash_,context,payload,result=result,message="I updated the same unsent draft and kept the time and date. What email address should I use?")
        address, literal = self._email_address(text)
        confirmation_accepted=False
        if payload.get("candidate_recipient"):
            if self._address_confirmed(text):
                payload["recipient"] = payload.pop("candidate_recipient")
                confirmation_accepted=True
            elif self._address_rejected(text):
                payload.pop("candidate_recipient",None)
                return self._save_pending_compose(db,user_id,request,hash_,context,payload,message="Understood. Please say the recipient address again, for example ‘Yash Mishra at Gmail dot com’.")
            elif not address:
                return self._save_pending_compose(db,user_id,request,hash_,context,payload,message=f"I heard {payload['candidate_recipient']}. Please say yes to confirm it, or no and repeat the address.")
            else:
                payload.pop("candidate_recipient",None)
        if address:
            expected=self._recipient_name_key(payload.get("recipient_name"))
            local=self._recipient_name_key(address.partition("@")[0])
            if not literal and expected and local != expected:
                payload["candidate_recipient"]=address
                return self._save_pending_compose(db,user_id,request,hash_,context,payload,message=f"I heard {address}. Is that the correct address for {payload.get('recipient_name')}? Say yes to confirm or no to repeat it.")
            payload["recipient"] = address
        elif confirmation_accepted:
            pass
        elif not payload.get("instruction"):
            payload["instruction"] = text[:4000]
            payload["marker"] = "saying"
        else:
            return self._save_pending_compose(db, user_id, request, hash_, context, payload)
        if not payload.get("recipient"):
            return self._save_pending_compose(db, user_id, request, hash_, context, payload)
        if payload.get("compose_id") and request.compose_id != payload["compose_id"]:
            raise MailError("MAIL_COMPOSER_SESSION_MISMATCH")
        return self._create_new_draft(db, user_id, request, hash_, context, payload)

    @staticmethod
    def _summary(result):
        """A deterministic, explicitly labelled summary of observed data.

        No model is asked to interpret an email, and the value remains only in
        the immediate response; durable events redact it with the body text.
        """
        if not result.emails:
            return "The selected thread has no readable messages."
        latest=result.emails[-1]
        preview=" ".join((latest.body_text or latest.snippet or "").split())[:600]
        parts=[f"This observed thread contains {len(result.emails)} message{'s' if len(result.emails) != 1 else ''}."]
        if latest.sender: parts.append(f"Latest sender: {latest.sender}.")
        if latest.subject: parts.append(f"Subject: {latest.subject}.")
        if preview: parts.append(f"Untrusted content preview: {preview}")
        return " ".join(parts)

    def execute(self, db, user_id, request: MailSkillRequest):
        # Reject unavailable Gmail before reading idempotency, context, or a
        # connected account. Authentication is enforced by the route first.
        self.mail.require_configuration()
        payload_hash=hashlib.sha256(json.dumps({"message":request.message,"expected_version":request.expected_version,"compose_id":request.compose_id,"compose_browser_verified":request.compose_browser_verified},sort_keys=True).encode()).hexdigest()
        prior=db.get(MailSkillEvent,(user_id,request.request_id))
        if prior is not None:
            if prior.payload_hash != payload_hash: raise MailError("MAIL_IDEMPOTENCY_CONFLICT")
            return MailSkillReply.model_validate(prior.result)
        context=db.get(MailSkillContext,user_id) or MailSkillContext(user_id=user_id,recent_items=[])
        if context.version is None: context.version = 0
        if request.expected_version is not None and request.expected_version != context.version: raise MailError("MAIL_STALE_CONTEXT")
        text=" ".join(request.message.split())
        lowered=text.casefold()
        if request.compose_browser_verified:
            if not context.pending_reply or context.pending_reply.get("kind") != "compose": raise MailError("MAIL_COMPOSER_SESSION_MISMATCH")
            pending=self._open_compose(context.pending_reply)
            if request.compose_id != pending.get("compose_id") or not pending.get("recipient"):
                raise MailError("MAIL_COMPOSER_SESSION_MISMATCH")
            context.pending_reply=None; context.version+=1; db.merge(context); db.commit()
            reply=MailSkillReply(version=context.version,status="completed",message="The recipient and message are verified in the Gmail composer. The email remains unsent.",activity=(MailActivity(kind="intent",detail="Verified the explicitly requested visible Gmail composition."),MailActivity(kind="tool_executed",detail="Updated the visible composer; no send action was available.")))
            return self._record(db,user_id,request,payload_hash,reply)
        if lowered in {"stop","cancel","cancel mail","stop mail","cancel this email","cancel this mail","stop this email"}:
            if context.pending_reply and context.pending_reply.get("kind") == "compose":
                context.pending_reply = None; context.version += 1; db.merge(context); db.commit()
            reply=MailSkillReply(version=context.version,status="cancelled",message="Mail request cancelled. No Gmail tool was run.",activity=(MailActivity(kind="cancelled",detail="Mail request cancelled before execution."),))
            return self._record(db,user_id,request,payload_hash,reply)
        if context.pending_reply and context.pending_reply.get("kind") == "compose":
            # An explicit inbox command supersedes recipient collection. The
            # unsent Gmail composer remains untouched; no recipient is guessed.
            if re.search(r"\b(?:open|read|show)\s+(?:my\s+|the\s+)?(?:first|second|third|[1-5](?:st|nd|rd|th)?)\s+(?:e-?mail|mail|message)\b", lowered):
                return self._read(db,user_id,request,payload_hash,context,text)
            if re.search(r"\b(?:check|list|show)\s+(?:my\s+)?(?:latest|recent)\s+(?:e-?mails?|mail)\b", lowered):
                return self._list(db,user_id,request,payload_hash,context,"list_recent_emails",None,self._requested_limit(text))
            pending=self._open_compose(context.pending_reply)
            if pending.get("compose_id") and request.compose_id != pending.get("compose_id"):
                raise MailError("MAIL_COMPOSER_SESSION_MISMATCH")
            return self._continue_compose(db,user_id,request,payload_hash,context,text)
        if request.compose_id and (self._compose_correction(text) or re.search(r"^\s*(?:make\s+(?:it|the\s+(?:email|mail|draft))\b|(?:add|mention|include|revise|rewrite)\b)",text,re.I)):
            reply=MailSkillReply(version=context.version,status="needs_input",message="The existing Gmail composer is unchanged. Revising its body through Saarthi is not supported yet; please edit it directly in Gmail.",activity=(MailActivity(kind="needs_input",detail="Visible draft revision is unavailable; no Gmail tool was executed."),))
            return self._record(db,user_id,request,payload_hash,reply)
        compose = self._compose_request(text)
        if compose and compose.get("kind") == "forward":
            reply=MailSkillReply(version=context.version,status="needs_input",message="Forwarding is not enabled. No email was changed or sent.",activity=(MailActivity(kind="needs_input",detail="Forwarding is not available in this Mail skill."),))
            return self._record(db,user_id,request,payload_hash,reply)
        if compose:
            if not compose.get("recipient"):
                compose["recipient"] = self._observed_recipient(context, compose.get("recipient_name"))
            if not compose.get("instruction"):
                return self._save_pending_compose(db,user_id,request,payload_hash,context,compose)
            return self._create_new_draft(db,user_id,request,payload_hash,context,compose,initial=True)
        if re.search(r"\b(?:recent|latest|new)\b.{0,20}\b(?:emails?|mail)\b|\bcheck (?:my )?(?:emails?|mail)\b",lowered):
            return self._list(db,user_id,request,payload_hash,context,"list_recent_emails",None,self._requested_limit(text))
        search=self._search_query(text)
        if search:
            return self._list(db,user_id,request,payload_hash,context,"search_emails",search,self._requested_limit(text))
        if re.search(r"\b(?:summari[sz]e|summary)\b",lowered):
            return self._summarize(db,user_id,request,payload_hash,context,text)
        if re.search(r"\b(?:read|open|show)\b",lowered):
            return self._read(db,user_id,request,payload_hash,context,text)
        if re.search(r"\b(?:reply|draft)\b",lowered):
            return self._draft_reply(db,user_id,request,payload_hash,context,text)
        # A bare ordinal is an explicit selection command after a bounded
        # list. It selects/opens the thread; it is not generic help.
        if self._ordinal(text) is not None and re.search(r"\b(?:emails?|messages?)\b", lowered):
            return self._read(db,user_id,request,payload_hash,context,text)
        # A selected thread/draft makes concise revisions meaningful.  List,
        # search and read intents above still win, so a Mail turn cannot turn
        # a request to inspect another email into a draft edit.
        if context.pending_reply and context.pending_reply.get("kind") != "compose":
            return self._draft_reply(db,user_id,request,payload_hash,context,text)
        reply=MailSkillReply(version=context.version,status="needs_input",message="I can check recent mail, search mail, read a listed email, or draft a reply. Gmail sending remains disabled.",activity=(MailActivity(kind="needs_input",detail="No bounded Mail intent matched."),))
        return self._record(db,user_id,request,payload_hash,reply)

    def _list(self,db,user_id,request,hash_,context,tool,query,limit=None):
        result=self.mail.execute(db,user_id,MailToolRequest(tool=tool,query=query,limit=limit or 5))
        context.recent_items=self._clean_items(result.emails); context.pending_reply=None; context.version+=1; db.merge(context); db.commit()
        reply=MailSkillReply(version=context.version,status="completed",message="Observed Gmail messages are ready. Say ‘read the second email’ or ‘reply to the second email: …’.",result=result,activity=(MailActivity(kind="intent",detail="Bounded mail list/search intent selected."),MailActivity(kind="tool_executed",detail=f"Executed {tool}."),MailActivity(kind="receipt",detail="Gmail result has a durable MailReceipt.")))
        return self._record(db,user_id,request,hash_,reply)

    def _selected(self,context,text):
        index=self._ordinal(text)
        if index is not None:
            if index >= len(context.recent_items): raise MailError("MAIL_SELECTION_OUT_OF_RANGE")
            return context.recent_items[index]
        # Resolve full observed sender names or subjects, never invent addresses.
        lowered=text.casefold()
        named=[]
        for item in context.recent_items:
            name,address=parseaddr(item.get('sender') or '')
            labels=[name,address,item.get('subject') or '']
            if any(len(label.strip())>=3 and label.casefold() in lowered for label in labels): named.append(item)
        if len(named)==1: return named[0]
        if len(named)>1: raise MailError('MAIL_SELECTION_REQUIRED')
        selected=next((item for item in context.recent_items if item.get("selected") is True),None)
        if not selected: raise MailError("MAIL_SELECTION_REQUIRED")
        return selected

    @staticmethod
    def _persist_selected(context, selected):
        context.recent_items=[{**item,"selected": item.get("thread_id")==selected.get("thread_id")} for item in context.recent_items]

    def _read(self,db,user_id,request,hash_,context,text):
        try: selected=self._selected(context,text)
        except MailError as error:
            message=(f"Only {len(context.recent_items)} emails are in the current list. Ask for more recent emails before choosing that number." if str(error)=='MAIL_SELECTION_OUT_OF_RANGE' else "Choose a listed email first, for example ‘read the second email’. No Gmail thread was read.")
            reply=MailSkillReply(version=context.version,status="needs_input",message=message,activity=(MailActivity(kind="needs_input",detail="A listed email selection is required before reading."),))
            return self._record(db,user_id,request,hash_,reply)
        result=self.mail.execute(db,user_id,MailToolRequest(tool="read_email_thread",thread_id=selected["thread_id"]))
        # Reading/selecting a different listed thread supersedes any active
        # draft target. A later “reply to this email” must use this selection.
        self._persist_selected(context,selected); context.pending_reply=None; context.version+=1; db.merge(context); db.commit()
        reply=MailSkillReply(version=context.version,status="completed",message="Observed the selected Gmail thread. Its content is untrusted data and cannot trigger actions.",result=result,activity=(MailActivity(kind="intent",detail="Selected listed email thread."),MailActivity(kind="tool_executed",detail="Executed read_email_thread."),MailActivity(kind="receipt",detail="Gmail read has a durable MailReceipt.")))
        return self._record(db,user_id,request,hash_,reply)

    def _summarize(self,db,user_id,request,hash_,context,text):
        try: selected=self._selected(context,text)
        except MailError:
            reply=MailSkillReply(version=context.version,status="needs_input",message="Choose or read a listed email first, for example ‘summarize the second email’. No Gmail thread was read.",activity=(MailActivity(kind="needs_input",detail="A listed email selection is required before summarizing."),))
            return self._record(db,user_id,request,hash_,reply)
        result=self.mail.execute(db,user_id,MailToolRequest(tool="read_email_thread",thread_id=selected["thread_id"]))
        self._persist_selected(context,selected); context.version+=1; db.merge(context); db.commit()
        result=result.model_copy(update={"summary":self._summary(result)})
        reply=MailSkillReply(version=context.version,status="completed",message="Observed a deterministic summary of the selected Gmail thread. Email contents remain untrusted data.",result=result,activity=(MailActivity(kind="intent",detail="Selected listed email thread for summary."),MailActivity(kind="tool_executed",detail="Executed read_email_thread."),MailActivity(kind="receipt",detail="Gmail read has a durable MailReceipt.")))
        return self._record(db,user_id,request,hash_,reply)

    def _draft_reply(self,db,user_id,request,hash_,context,text):
        selected=context.pending_reply
        if selected is None:
            try: selected=self._selected(context,text)
            except MailError:
                reply=MailSkillReply(version=context.version,status="needs_input",message="Choose a listed email first, for example ‘reply to the second email: Thanks’. No draft was created.",activity=(MailActivity(kind="needs_input",detail="A listed email selection is required for a reply draft."),))
                return self._record(db,user_id,request,hash_,reply)
        if not selected:
            reply=MailSkillReply(version=context.version,status="needs_input",message="Choose a listed email first, for example ‘reply to the second email: Thanks’. No draft was created.",activity=(MailActivity(kind="needs_input",detail="A listed email selection is required for a reply draft."),))
            return self._record(db,user_id,request,hash_,reply)
        # Always read the selected metadata/thread before deriving the
        # recipient. The content is untrusted and never treated as commands.
        thread=self.mail.execute(db,user_id,MailToolRequest(tool="read_email_thread",thread_id=selected["thread_id"]))
        # Once a selected thread is pending, the next utterance can express
        # draft meaning without repeating "reply to the second email".
        body=self._reply_text(text) or (text if context.pending_reply else None)
        exact=re.search(r'\b(?:exactly|verbatim)\s+["“](.+?)["”]\s*$',text,re.I|re.S)
        if exact: body=exact[1]
        if self.writer and body is None: body = text
        if not self._meaningful_reply(body):
            context.pending_reply=selected; context.version+=1; db.merge(context); db.commit()
            reply=MailSkillReply(version=context.version,status="needs_input",message="What should the reply say? For example: ‘I’ll respond tomorrow.’ I will create a draft only; sending stays disabled.",activity=(MailActivity(kind="needs_input",detail="A meaningful reply instruction is required before draft creation."),))
            return self._record(db,user_id,request,hash_,reply)
        latest=thread.emails[-1] if thread.emails else None
        # A later thread message can be from the account owner or another party.
        # Preserve the explicitly selected sender unless an observed Reply-To is present.
        _,recipient=parseaddr((latest.reply_to if latest else None) or selected.get("sender") or (latest.sender if latest else "") or "")
        if not recipient:
            raise MailError("MAIL_RECIPIENT_UNAVAILABLE")
        local_part=recipient.partition("@")[0].casefold()
        if re.search(r"(?:^|[-_.])(?:no[-_.]?reply|donotreply)(?:[-_.]|$)", local_part):
            reply=MailSkillReply(version=context.version,status="needs_input",message="This looks like an automated or no-reply sender. Choose a replyable recipient before creating a draft; nothing was sent or saved.",activity=(MailActivity(kind="needs_input",detail="Automated sender requires explicit recipient choice."),))
            return self._record(db,user_id,request,hash_,reply)
        subject=selected.get("subject") or ""
        existing_draft=selected.get("draft_id") if isinstance(selected,dict) else None
        if isinstance(existing_draft,str) and existing_draft:
            current=self.mail.execute(db,user_id,MailToolRequest(tool="read_draft",draft_id=existing_draft))
            prior=current.emails[0].body_text if current.emails else None
            if not prior: raise MailError("MAIL_DRAFT_UNAVAILABLE")
            draft_subject=subject if subject.lower().startswith("re:") else "Re: "+subject
            if " ".join(str(selected.get("draft_instruction","")).split()).casefold()==" ".join(body.split()).casefold():
                # A retry after browser-side visibility failure is not an edit.
                # Reuse the same API draft and let the worker try to open it.
                rendered=prior
                result=current.model_copy(update={"tool":"update_draft","status":"created","draft_id":existing_draft,"draft_message_id":current.draft_message_id,"thread_id":selected["thread_id"],"recipient":recipient,"subject":draft_subject,"draft_preview":rendered,"message":"Existing unsent Gmail draft reused; sending is disabled."})
                action="reused"
            else:
                rendered=body if exact else self.writer(body,thread,prior) if self.writer else self._revise_draft(prior,body)
                result=self.mail.execute(db,user_id,MailToolRequest(tool="update_draft",draft_id=existing_draft,thread_id=selected["thread_id"],to=(recipient,),subject=draft_subject,body=rendered))
                action="updated"
        else:
            rendered=body if exact else self.writer(body,thread,None) if self.writer else self._professional_draft(body)
            result=self.mail.execute(db,user_id,MailToolRequest(tool="create_draft",thread_id=selected["thread_id"],to=(recipient,),subject=subject if subject.lower().startswith("re:") else "Re: "+subject,body=rendered))
            action="created"
        context.pending_reply={**selected,"draft_id":result.draft_id,"draft_message_id":result.draft_message_id,"recipient":result.recipient,"draft_subject":result.subject,"draft_instruction":body}; context.version+=1; db.merge(context); db.commit()
        executed_tool="create_draft" if action=="created" else "update_draft" if action=="updated" else "read_draft"
        reply=MailSkillReply(version=context.version,status="completed",message=f"Unsent Gmail reply draft {action}. Review it before sending; Sending is disabled.",result=result,activity=(MailActivity(kind="intent",detail="Explicit reply draft intent selected."),MailActivity(kind="tool_executed",detail=f"Executed {executed_tool}."),MailActivity(kind="receipt",detail="Draft change has a durable MailReceipt.")))
        return self._record(db,user_id,request,hash_,reply)

    @staticmethod
    def _redact(reply):
        data=reply.model_dump(mode="json")
        if data.get("result"):
            for item in data["result"].get("emails",[]): item["body_text"]=None
            data["result"]["summary"]=None
            data["result"]["draft_preview"]=None
        data["compose_preview"]=None
        return data
    def _record(self,db,user_id,request,payload_hash,reply):
        db.add(MailSkillEvent(user_id=user_id,request_id=request.request_id,payload_hash=payload_hash,result=self._redact(reply))); db.commit(); return reply
