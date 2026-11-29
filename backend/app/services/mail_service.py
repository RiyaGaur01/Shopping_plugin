"""Server-owned Gmail OAuth and typed, receipt-backed read/draft tools."""
import base64
import hashlib
import logging
import html
import re
import secrets
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode, urlsplit

import httpx
from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy import delete
from sqlalchemy.exc import SQLAlchemyError

from app.models.mail import MailConnection, MailOAuthState, MailReceipt
from app.schemas.mail import MailItem, MailToolRequest, MailToolResult

SCOPES = ("https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose")
logger = logging.getLogger(__name__)

# Google error messages and arbitrary reason strings are not safe to relay or
# log: they may include project/account details. Keep only documented, bounded
# machine identifiers needed for operator diagnosis.
SAFE_GOOGLE_STATUSES = {"PERMISSION_DENIED", "UNAUTHENTICATED", "RESOURCE_EXHAUSTED", "UNAVAILABLE", "FAILED_PRECONDITION"}
SAFE_GOOGLE_REASONS = {"accessNotConfigured", "SERVICE_DISABLED", "insufficientPermissions", "orgPolicyViolation", "organizationPolicy"}
API_DISABLED_REASONS = {"accessNotConfigured", "SERVICE_DISABLED"}
INSUFFICIENT_PERMISSION_REASONS = {"insufficientPermissions"}
POLICY_RESTRICTED_REASONS = {"orgPolicyViolation", "organizationPolicy"}


class MailError(ValueError): pass


class MailService:
    def __init__(self, settings, *, client=None):
        self.settings, self.client = settings, client or httpx.Client(timeout=20, trust_env=False)

    def configuration_error(self):
        """Return a safe configuration code without contacting Google."""
        if not self.settings.GMAIL_ENABLED:
            return "MAIL_NOT_CONFIGURED"
        if not self.settings.GMAIL_CLIENT_ID or self.settings.GMAIL_CLIENT_SECRET is None or not self.settings.GMAIL_CLIENT_SECRET.get_secret_value():
            return "MAIL_CONFIGURATION_INVALID"
        try:
            uri = urlsplit(self.settings.GMAIL_REDIRECT_URI)
            if uri.scheme not in {"http", "https"} or not uri.hostname or uri.username or uri.password or uri.query or uri.fragment or (uri.scheme == "http" and uri.hostname not in {"localhost", "127.0.0.1", "::1"}):
                return "MAIL_CONFIGURATION_INVALID"
            self._fernet()
        except MailError:
            return "MAIL_CONFIGURATION_INVALID"
        return None

    def require_configuration(self):
        error = self.configuration_error()
        if error:
            raise MailError(error)

    def _fernet(self):
        if not self.settings.GMAIL_ENABLED or self.settings.GMAIL_TOKEN_ENCRYPTION_KEY is None: raise MailError("MAIL_NOT_CONFIGURED")
        try: return Fernet(self.settings.GMAIL_TOKEN_ENCRYPTION_KEY.get_secret_value().encode())
        except (ValueError, TypeError): raise MailError("MAIL_NOT_CONFIGURED") from None

    def _cipher(self, value): return self._fernet().encrypt(value.encode()).decode()
    def _plain(self, value):
        try: return self._fernet().decrypt(value.encode()).decode()
        except (InvalidToken, UnicodeDecodeError): raise MailError("MAIL_CONNECTION_INVALID") from None

    @staticmethod
    def _commit_oauth_state(db):
        """Commit state consumption before any external OAuth operation.

        FastAPI closes a dependency session by rolling back uncommitted work.
        A bare flush therefore left a failed callback's state valid and made the
        Side Panel appear permanently ``connecting``.  Database failures remain
        explicit but never expose database/provider detail to the browser.
        """
        try:
            db.commit()
        except SQLAlchemyError as error:
            db.rollback()
            raise MailError("MAIL_OAUTH_PERSISTENCE_FAILED") from error

    @staticmethod
    def _safe_google_profile_identifiers(response):
        """Extract only allowlisted Google API identifiers, never messages."""
        safe_status = "unknown"
        safe_reason = "unknown"
        try:
            payload = response.json()
            error = payload.get("error") if isinstance(payload, dict) else None
            if not isinstance(error, dict):
                return safe_status, safe_reason
            status = error.get("status")
            if status in SAFE_GOOGLE_STATUSES:
                safe_status = status
            errors = error.get("errors")
            if isinstance(errors, list):
                for entry in errors:
                    reason = entry.get("reason") if isinstance(entry, dict) else None
                    if reason in SAFE_GOOGLE_REASONS:
                        safe_reason = reason
                        break
        except (TypeError, ValueError):
            pass
        return safe_status, safe_reason

    @staticmethod
    def _profile_error(http_status, category, google_status="unknown", google_reason="unknown"):
        """Log bounded diagnostics, never provider response bodies or identity."""
        logger.warning("mail_gmail_profile_failed category=%s http_status=%s google_status=%s google_reason=%s", category, http_status, google_status, google_reason)
        raise MailError(category)

    def authorization_url(self, db, user_id):
        self.require_configuration()
        state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(64)
        # One user has one current authorization attempt.  Replacing abandoned
        # attempts avoids a stale state keeping status at "connecting" after a
        # popup is closed; it also keeps every state single-use.
        db.execute(delete(MailOAuthState).where(MailOAuthState.user_id==user_id))
        db.add(MailOAuthState(state_hash=hashlib.sha256(state.encode()).hexdigest(), user_id=user_id, verifier_ciphertext=self._cipher(verifier), expires_at=datetime.now(timezone.utc)+timedelta(minutes=10)))
        self._commit_oauth_state(db)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
        return "https://accounts.google.com/o/oauth2/v2/auth?" + urlencode({"client_id":self.settings.GMAIL_CLIENT_ID,"redirect_uri":self.settings.GMAIL_REDIRECT_URI,"response_type":"code","scope":" ".join(SCOPES),"access_type":"offline","include_granted_scopes":"true","prompt":"consent","state":state,"code_challenge":challenge,"code_challenge_method":"S256"})

    def callback(self, db, state, code):
        record = db.get(MailOAuthState, hashlib.sha256(state.encode()).hexdigest())
        if record is None:
            raise MailError("MAIL_OAUTH_STATE_INVALID")
        if record.expires_at <= datetime.now(timezone.utc):
            db.delete(record)
            self._commit_oauth_state(db)
            raise MailError("MAIL_OAUTH_STATE_INVALID")
        user_id, verifier_ciphertext = record.user_id, record.verifier_ciphertext
        try:
            verifier = self._plain(verifier_ciphertext)
        except MailError:
            # An undecryptable verifier cannot safely be retried.  Consume it
            # before returning the generic failure page.
            db.delete(record)
            self._commit_oauth_state(db)
            raise
        # State/code are one-time credentials. Persist their consumption before
        # the token request so a failed exchange cannot be replayed, and remove
        # abandoned attempts for this same authenticated user as well.
        db.execute(delete(MailOAuthState).where(MailOAuthState.user_id==user_id))
        self._commit_oauth_state(db)
        self.require_configuration()
        try:
            response = self.client.post("https://oauth2.googleapis.com/token", data={"code":code,"client_id":self.settings.GMAIL_CLIENT_ID,"client_secret":self.settings.GMAIL_CLIENT_SECRET.get_secret_value(),"redirect_uri":self.settings.GMAIL_REDIRECT_URI,"grant_type":"authorization_code","code_verifier":verifier})
        except httpx.HTTPError as error:
            raise MailError("MAIL_OAUTH_UNAVAILABLE") from error
        if response.status_code != 200: raise MailError("MAIL_OAUTH_EXCHANGE_FAILED")
        try: token = response.json()
        except ValueError as error: raise MailError("MAIL_OAUTH_EXCHANGE_FAILED") from error
        if not isinstance(token, dict): raise MailError("MAIL_OAUTH_EXCHANGE_FAILED")
        access_token, refresh = token.get("access_token"), token.get("refresh_token")
        if not isinstance(access_token, str) or not access_token:
            raise MailError("MAIL_OAUTH_ACCESS_TOKEN_MISSING")
        if not isinstance(refresh, str) or not refresh: raise MailError("MAIL_REFRESH_TOKEN_MISSING")
        try:
            # Gmail users.getProfile works with gmail.readonly.  OAuth's
            # userinfo endpoint is intentionally not used, so no openid/email
            # scopes are requested merely to obtain the connected mailbox.
            profile = self.client.get("https://gmail.googleapis.com/gmail/v1/users/me/profile", headers={"Authorization":"Bearer "+access_token})
        except httpx.HTTPError as error:
            raise MailError("MAIL_PROFILE_UNAVAILABLE") from error
        if profile.status_code in {401,403}:
            google_status, google_reason = self._safe_google_profile_identifiers(profile)
            if google_reason in API_DISABLED_REASONS:
                self._profile_error(profile.status_code,"MAIL_PROFILE_API_DISABLED",google_status,google_reason)
            if google_reason in INSUFFICIENT_PERMISSION_REASONS:
                self._profile_error(profile.status_code,"MAIL_PROFILE_INSUFFICIENT_PERMISSIONS",google_status,google_reason)
            if google_reason in POLICY_RESTRICTED_REASONS:
                self._profile_error(profile.status_code,"MAIL_PROFILE_POLICY_RESTRICTED",google_status,google_reason)
            self._profile_error(profile.status_code,"MAIL_PROFILE_AUTHORIZATION_FAILED",google_status,google_reason)
        if profile.status_code == 429 or profile.status_code >= 500:
            self._profile_error(profile.status_code,"MAIL_PROFILE_UNAVAILABLE")
        if profile.status_code != 200:
            self._profile_error(profile.status_code,"MAIL_PROFILE_REQUEST_FAILED")
        try: profile_data = profile.json()
        except ValueError:
            self._profile_error(profile.status_code,"MAIL_PROFILE_INVALID_RESPONSE")
        if not isinstance(profile_data, dict) or not isinstance(profile_data.get("emailAddress"), str):
            self._profile_error(profile.status_code,"MAIL_PROFILE_INVALID_RESPONSE")
        db.merge(MailConnection(user_id=user_id, google_email=profile_data["emailAddress"], refresh_token_ciphertext=self._cipher(refresh), scopes=" ".join(SCOPES), authorization_state="active"))
        self._commit_oauth_state(db)

    def disconnect(self, db, user_id): db.execute(delete(MailConnection).where(MailConnection.user_id==user_id)); db.commit()
    @staticmethod
    def _set_authorization_state(db, row, state):
        row.authorization_state = state
        db.add(row)
        db.commit()

    def _access(self, db, user_id):
        self.require_configuration()
        row=db.get(MailConnection,user_id)
        if row is None: raise MailError("MAIL_NOT_CONNECTED")
        if row.authorization_state == "expired":
            raise MailError("MAIL_TOKEN_REFRESH_FAILED")
        if row.authorization_state == "invalid":
            raise MailError("MAIL_CONNECTION_INVALID")
        try:
            refresh_token = self._plain(row.refresh_token_ciphertext)
        except MailError:
            self._set_authorization_state(db, row, "invalid")
            raise
        try:
            response=self.client.post("https://oauth2.googleapis.com/token",data={"client_id":self.settings.GMAIL_CLIENT_ID,"client_secret":self.settings.GMAIL_CLIENT_SECRET.get_secret_value(),"refresh_token":refresh_token,"grant_type":"refresh_token"})
        except httpx.HTTPError as error:
            raise MailError("MAIL_OAUTH_UNAVAILABLE") from error
        if response.status_code != 200 or not isinstance(response.json().get("access_token"),str):
            if response.status_code in {400, 401}:
                self._set_authorization_state(db, row, "expired")
                raise MailError("MAIL_TOKEN_REFRESH_FAILED")
            raise MailError("MAIL_OAUTH_UNAVAILABLE")
        if row.authorization_state != "active":
            self._set_authorization_state(db, row, "active")
        return response.json()["access_token"]
    @staticmethod
    def _item(data):
        headers={h.get("name","").lower():h.get("value") for h in data.get("payload",{}).get("headers",[]) if isinstance(h,dict)}
        def text(part):
            body=part.get("body",{}) if isinstance(part,dict) else {}
            raw=body.get("data") if isinstance(body,dict) else None
            if isinstance(raw,str) and part.get("mimeType") in {"text/plain","text/html"}:
                try:
                    value=base64.urlsafe_b64decode(raw + "=" * (-len(raw)%4)).decode("utf-8","replace")
                    if part.get("mimeType")=="text/html":
                        value=re.sub(r"(?is)<(script|style|noscript).*?>.*?</\1>"," ",value)
                        value=re.sub(r"(?s)<[^>]+>"," ",value)
                    # Do not present tracking URLs, invisible padding, or raw
                    # markup as a conversational email body.
                    value=html.unescape(value).replace("\u200b","").replace("\ufeff","")
                    value=re.sub(r"https?://\S+","[link removed]",value)
                    return " ".join(value.split())
                except ValueError: return ""
            if not isinstance(part,dict): return ""
            parts=[item for item in part.get("parts",[]) if isinstance(item,dict)]
            plain=next((text(item) for item in parts if item.get("mimeType")=="text/plain"),"")
            return plain or "".join(text(item) for item in parts)
        return MailItem(message_id=str(data["id"]),thread_id=str(data["threadId"]),sender=headers.get("from"),reply_to=headers.get("reply-to"),subject=headers.get("subject"),received_at=headers.get("date"),snippet=str(data.get("snippet", ""))[:500] or None,body_text=text(data.get("payload",{}))[:20_000] or None)
    def execute(self, db, user_id, request: MailToolRequest):
        token=self._access(db,user_id); headers={"Authorization":"Bearer "+token}; base="https://gmail.googleapis.com/gmail/v1/users/me"
        if request.tool in {"list_recent_emails","search_emails"}:
            params={"maxResults":request.limit or 20};
            if request.tool=="search_emails": params["q"]=request.query
            try: response=self.client.get(base+"/messages",headers=headers,params=params)
            except httpx.HTTPError as error: raise MailError("MAIL_API_UNAVAILABLE") from error
            if response.status_code!=200: raise MailError("MAIL_API_FAILED")
            emails=[]
            for ref in response.json().get("messages",[])[:request.limit or 20]:
                message_id = ref.get("id") if isinstance(ref, dict) else None
                if not isinstance(message_id, str) or not message_id:
                    raise MailError("MAIL_API_INVALID_RESPONSE")
                try: message=self.client.get(base+"/messages/"+message_id,headers=headers,params={"format":"metadata","metadataHeaders":["From","Subject","Date"]})
                except httpx.HTTPError as error: raise MailError("MAIL_API_UNAVAILABLE") from error
                if message.status_code != 200: raise MailError("MAIL_API_FAILED")
                try: emails.append(self._item(message.json()))
                except (KeyError, TypeError, ValueError) as error: raise MailError("MAIL_API_INVALID_RESPONSE") from error
            return self._receipt(db,user_id,request.tool,"observed",None,MailToolResult(receipt_id="",tool=request.tool,status="observed",emails=tuple(emails),message="Observed Gmail messages."))
        if request.tool=="read_email_thread":
            try: response=self.client.get(base+"/threads/"+request.thread_id,headers=headers,params={"format":"full"})
            except httpx.HTTPError as error: raise MailError("MAIL_API_UNAVAILABLE") from error
            if response.status_code!=200: raise MailError("MAIL_THREAD_UNAVAILABLE")
            try: emails=tuple(self._item(item) for item in response.json().get("messages",[])[:50])
            except (KeyError, TypeError, ValueError) as error: raise MailError("MAIL_API_INVALID_RESPONSE") from error
            return self._receipt(db,user_id,request.tool,"observed",request.thread_id,MailToolResult(receipt_id="",tool=request.tool,status="observed",emails=emails,thread_id=request.thread_id,message="Observed Gmail thread metadata."))
        if request.tool=="read_draft":
            try: response=self.client.get(base+"/drafts/"+request.draft_id,headers=headers,params={"format":"full"})
            except httpx.HTTPError as error: raise MailError("MAIL_API_UNAVAILABLE") from error
            if response.status_code!=200: raise MailError("MAIL_DRAFT_UNAVAILABLE")
            try:
                draft=response.json()
                message=draft.get("message") if isinstance(draft,dict) else None
                if not isinstance(message,dict): raise ValueError("missing message")
                emails=(self._item(message),)
            except (KeyError, TypeError, ValueError) as error: raise MailError("MAIL_API_INVALID_RESPONSE") from error
            return self._receipt(db,user_id,request.tool,"observed",request.draft_id,MailToolResult(receipt_id="",tool=request.tool,status="observed",emails=emails,thread_id=emails[0].thread_id,draft_id=request.draft_id,draft_message_id=emails[0].message_id,recipient=request.to[0] if request.to else None,subject=emails[0].subject,message="Observed Gmail draft metadata."))
        mime_headers=((["To: "+", ".join(request.to)] if request.to else [])+["Subject: "+request.subject])
        raw=base64.urlsafe_b64encode(("\r\n".join(mime_headers)+"\r\n\r\n"+request.body).encode()).rstrip(b"=").decode()
        message={"raw":raw}
        if request.thread_id: message["threadId"]=request.thread_id
        try:
            response=self.client.post(base+"/drafts",headers=headers,json={"message":message}) if request.tool=="create_draft" else self.client.put(base+"/drafts/"+request.draft_id,headers=headers,json={"id":request.draft_id,"message":message})
        except httpx.HTTPError as error: raise MailError("MAIL_API_UNAVAILABLE") from error
        if response.status_code not in {200,201}: raise MailError("MAIL_DRAFT_FAILED")
        data=response.json(); draft_id=data.get("id")
        if not isinstance(draft_id, str) or not draft_id: raise MailError("MAIL_API_INVALID_RESPONSE")
        draft_message=data.get("message") if isinstance(data.get("message"),dict) else None
        thread_id=draft_message.get("threadId") if draft_message else None
        message_id=draft_message.get("id") if draft_message else None
        if not isinstance(message_id,str) or not message_id: raise MailError("MAIL_DRAFT_IDENTITY_INVALID")
        if request.thread_id and thread_id != request.thread_id: raise MailError("MAIL_DRAFT_IDENTITY_INVALID")
        if thread_id is not None and not isinstance(thread_id,str): raise MailError("MAIL_DRAFT_IDENTITY_INVALID")
        verb="updated" if request.tool=="update_draft" else "created"
        return self._receipt(db,user_id,request.tool,verb,draft_id,MailToolResult(receipt_id="",tool=request.tool,status="created",draft_id=draft_id,draft_message_id=message_id,thread_id=thread_id if isinstance(thread_id,str) and thread_id else None,recipient=request.to[0] if request.to else None,subject=request.subject,draft_preview=request.body,message=f"Gmail draft {verb}; sending is disabled."))
    def _receipt(self,db,user_id,tool,status,resource,result):
        receipt=MailReceipt(user_id=user_id,tool=tool,status=status,provider_resource_id=resource); db.add(receipt); db.commit(); return result.model_copy(update={"receipt_id":str(receipt.receipt_id)})
