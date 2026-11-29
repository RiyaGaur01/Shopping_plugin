from datetime import datetime, timezone
import logging

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi.responses import HTMLResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.deps import get_current_user
from app.models.user import User
from app.models.mail import MailConnection, MailOAuthState
from app.schemas.mail import MailSkillReply, MailSkillRequest, MailToolRequest, MailToolResult
from app.services.mail_service import MailError, MailService
from app.services.mail_skill_service import MailSkillService

router = APIRouter(prefix="/v1/mail", tags=["mail"])
logger = logging.getLogger(__name__)

def service(): return MailService(get_settings())
def fail(error):
    code=str(error)
    status=503 if code in {"MAIL_NOT_CONFIGURED","MAIL_CONFIGURATION_INVALID","MAIL_OAUTH_UNAVAILABLE","MAIL_OAUTH_PERSISTENCE_FAILED","MAIL_API_UNAVAILABLE"} else 409 if code in {"MAIL_NOT_CONNECTED","MAIL_CONNECTION_INVALID","MAIL_TOKEN_REFRESH_FAILED","MAIL_STALE_CONTEXT","MAIL_IDEMPOTENCY_CONFLICT","MAIL_SELECTION_REQUIRED","MAIL_THREAD_UNAVAILABLE"} else 502
    raise HTTPException(status_code=status,detail={"code":code,"message":"Mail operation could not be completed."})

@router.post("/connect")
def connect(current: User=Depends(get_current_user),db: Session=Depends(get_db)):
    try: return {"authorization_url":service().authorization_url(db,current.id)}
    except MailError as error: fail(error)

@router.get("/connect")
def connection(current: User=Depends(get_current_user),db: Session=Depends(get_db)):
    error=service().configuration_error()
    if error:
        return {"configured":False,"connected":False,"email":None,"sending_enabled":False,"state":"disabled" if error=="MAIL_NOT_CONFIGURED" else "configuration_error","error_code":error}
    row=db.get(MailConnection,current.id)
    if row is not None:
        state={"expired":"expired_authorization","invalid":"invalid_authorization"}.get(row.authorization_state,"connected")
        return {"configured":True,"connected":state=="connected","email":row.google_email if state=="connected" else None,"sending_enabled":False,"state":state,"error_code":None}
    connecting=db.scalar(select(MailOAuthState.state_hash).where(MailOAuthState.user_id==current.id,MailOAuthState.expires_at>datetime.now(timezone.utc)).limit(1)) is not None
    return {"configured":True,"connected":False,"email":None,"sending_enabled":False,"state":"connecting" if connecting else "disconnected","error_code":None}

@router.get("/oauth/callback", response_class=HTMLResponse)
def callback(state: str=Query(max_length=500),code: str=Query(max_length=2000),db: Session=Depends(get_db)):
    try: service().callback(db,state,code)
    except MailError as error:
        # Deliberately log only a fixed internal category, never callback URL,
        # state/code values, tokens, secrets, or provider response bodies.
        failure=str(error)
        logger.warning("mail_oauth_callback_failed category=%s", failure if failure.startswith("MAIL_") else "MAIL_OAUTH_FAILED")
        return HTMLResponse("Gmail connection could not be completed. Return to Saarthi and start the connection again.",status_code=400)
    return HTMLResponse("Gmail connected. You may close this window.")

@router.delete("/connect",status_code=204,response_class=Response)
def disconnect(current: User=Depends(get_current_user),db: Session=Depends(get_db)):
    service().disconnect(db,current.id); return Response(status_code=204)

@router.post("/tools",response_model=MailToolResult)
def tool(request: MailToolRequest,current: User=Depends(get_current_user),db: Session=Depends(get_db)):
    try: return service().execute(db,current.id,request)
    except MailError as error: fail(error)

@router.post("/assist",response_model=MailSkillReply)
def assist(request: MailSkillRequest,current: User=Depends(get_current_user),db: Session=Depends(get_db)):
    from app.services.mail_writer import configured_writer
    try: return MailSkillService(service(), writer=configured_writer(get_settings())).execute(db,current.id,request)
    except MailError as error: fail(error)
