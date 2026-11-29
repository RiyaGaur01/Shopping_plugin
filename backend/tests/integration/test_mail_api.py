def test_mail_routes_require_authentication(client):
    assert client.get('/v1/mail/connect').status_code==401
    assert client.post('/v1/mail/connect').status_code==401
    assert client.post('/v1/mail/assist',json={'request_id':'x','message':'recent emails'}).status_code==401


def test_mail_assist_rejects_disabled_configuration_before_connection_lookup(client, auth_headers, monkeypatch):
    from app.config import Settings
    from app.routers import mail as mail_router
    monkeypatch.setattr(mail_router, 'get_settings', lambda: Settings(_env_file=None,GMAIL_ENABLED=False))
    status=client.get('/v1/mail/connect',headers=auth_headers)
    assert status.status_code==200 and status.json()=={'configured':False,'connected':False,'email':None,'sending_enabled':False,'state':'disabled','error_code':'MAIL_NOT_CONFIGURED'}
    reply=client.post('/v1/mail/assist',headers=auth_headers,json={'request_id':'mail-1','message':'check recent emails'})
    assert reply.status_code==503 and reply.json()['error']['code']=='MAIL_NOT_CONFIGURED'
    assert 'access_token' not in reply.text and 'refresh' not in reply.text


def test_oauth_callback_returns_safe_retry_page_without_leaking_failure_category(client, monkeypatch):
    from app.routers import mail as mail_router
    from app.services.mail_service import MailError

    class FailingMail:
        def callback(self, *_):
            raise MailError('MAIL_OAUTH_EXCHANGE_FAILED')

    monkeypatch.setattr(mail_router, 'service', lambda: FailingMail())
    logged=[]
    monkeypatch.setattr(mail_router.logger, 'warning', lambda template, category: logged.append((template,category)))
    response=client.get('/v1/mail/oauth/callback',params={'state':'safe-state','code':'safe-code'})
    assert response.status_code==400
    assert response.text=='Gmail connection could not be completed. Return to Saarthi and start the connection again.'
    assert 'MAIL_OAUTH_EXCHANGE_FAILED' not in response.text
    assert logged==[('mail_oauth_callback_failed category=%s','MAIL_OAUTH_EXCHANGE_FAILED')]
