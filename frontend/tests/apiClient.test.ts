import { test, describe } from 'node:test'
import assert from 'node:assert'
import {
  ShoppingApiClient,
  AuthError,
  NotFoundError,
  RateLimitError,
  NetworkError,
  ApiError,
  desktopFetch,
  type TokenProvider,
} from '../src/services/apiClient.ts'

describe('ShoppingApiClient Integration Unit Tests', () => {
  test('public privacy notice neither registers an identity nor sends bearer credentials', async () => {
    let calls = 0
    const client = new ShoppingApiClient({ tokenProvider: createMockTokenProvider('private-token'), customFetch: async (url, init) => {
      calls++
      assert.ok(String(url).endsWith('/v1/auth/privacy'))
      assert.equal(new Headers(init?.headers).get('Authorization'), null)
      return Response.json({ operator_setup_complete: false, payments_enabled: false })
    } })
    assert.equal((await client.getPrivacyNotice()).operator_setup_complete, false)
    assert.equal(calls, 1)
  })

  test('restore never registers a new identity or dispatches saved work', async () => {
    let calls = 0
    const anonymous = new ShoppingApiClient({ tokenProvider: createMockTokenProvider(), customFetch: async () => { calls++; throw new Error('No registration on restore') } })
    assert.equal(await anonymous.restoreAiConversation(), null)
    assert.equal(calls, 0)
    const existing = new ShoppingApiClient({ tokenProvider: createMockTokenProvider('existing'), customFetch: async (url, init) => {
      calls++
      assert.ok(String(url).endsWith('/v1/ai/conversations/latest'))
      assert.equal(init?.method, 'GET')
      assert.equal(init?.body, undefined)
      return Response.json(null)
    } })
    assert.equal(await existing.restoreAiConversation(), null)
    assert.equal(calls, 1)
    const invalid = new ShoppingApiClient({ tokenProvider: createMockTokenProvider('existing'), customFetch: async () => Response.json({ version: -1, work_ids: ['malformed'] }) })
    await assert.rejects(invalid.restoreAiConversation(), /could not be validated/)
  })

  test('optional cloud AI fallback is off by default and withdrawal applies to the next request', async () => {
    const permission: (string | null)[] = []
    const client = new ShoppingApiClient({ tokenProvider: createMockTokenProvider('existing'), customFetch: async (_url, init) => {
      permission.push(new Headers(init?.headers).get('X-Shopping-Cloud-Opt-In'))
      return Response.json({ plan_id: 'plan', status: 'needs_input', steps: [] })
    } })
    await client.planBrowserNavigation('search headphones', [], null)
    client.setCloudFallbackConsent(true)
    await client.planBrowserNavigation('search headphones', [], null)
    client.setCloudFallbackConsent(false)
    await client.planBrowserNavigation('search headphones', [], null)
    assert.deepEqual(permission, [null, 'true', null])
  })
  test('local voice uses authenticated bounded JSON through the packaged bridge', async () => {
    const bodies: Record<string, unknown>[] = []
    const client = new ShoppingApiClient({ tokenProvider: createMockTokenProvider('existing'), customFetch: async (url, init) => {
      assert.strictEqual(new Headers(init?.headers).get('Authorization'), 'Bearer existing')
      bodies.push(JSON.parse(init?.body as string))
      return String(url).endsWith('/transcribe') ? Response.json({ text: 'open flipkart', confidence: 0.9, processing: 'local' })
        : Response.json({ audio_base64: 'audio', content_type: 'audio/wav' })
    } })
    const result = await client.transcribeLocalAudio(new Blob(['RIFFexample'], { type: 'audio/wav' }))
    assert.equal(result.text, 'open flipkart')
    assert.deepEqual(bodies[0], { audio_base64: btoa('RIFFexample'), content_type: 'audio/wav' })
    await client.synthesizeLocalSpeech('Namaste')
    assert.deepEqual(bodies[1], { text: 'Namaste' })
    await assert.rejects(client.transcribeLocalAudio(new Blob(['video'], { type: 'video/webm' })))
    await assert.rejects(client.transcribeLocalAudio(new Blob([new Uint8Array(180001)], { type: 'audio/webm' })))
    await assert.rejects(client.synthesizeLocalSpeech('x'.repeat(221)))
    assert.equal(bodies.length, 2)
  })
  test('navigation planner receives direct user text and permitted tab IDs, never DOM', async () => {
    const client = new ShoppingApiClient({ tokenProvider: createMockTokenProvider('existing'), customFetch: async (input, init) => {
      assert.ok(String(input).endsWith('/v1/ai/navigation/plan'))
      assert.deepStrictEqual(JSON.parse(init?.body as string), { message: 'open amazon then search headphones', allowed_tab_ids: ['tab-1'], current_site: 'google' })
      return Response.json({ plan_id: 'plan', status: 'ready', steps: [], processing: 'rules' })
    } })
    assert.strictEqual((await client.planBrowserNavigation('open amazon then search headphones', ['tab-1'], 'google')).plan_id, 'plan')
  })
  test('data erasure requires an existing identity and never registers a replacement', async () => {
    let calls = 0
    const client = new ShoppingApiClient({ tokenProvider: createMockTokenProvider(), customFetch: async () => { calls++; throw new Error('Unexpected network call') } })
    await assert.rejects(() => client.eraseShoppingData(), AuthError)
    assert.strictEqual(calls, 0)
  })
  test('data erasure sends explicit confirmation under the current bearer identity', async () => {
    const client = new ShoppingApiClient({ tokenProvider: createMockTokenProvider('existing'), customFetch: async (input, init) => {
      assert.ok(String(input).endsWith('/v1/auth/data'))
      assert.strictEqual(init?.method, 'DELETE')
      assert.deepStrictEqual(JSON.parse(init?.body as string), { confirm: true })
      assert.strictEqual(new Headers(init?.headers).get('Authorization'), 'Bearer existing')
      return new Response(null, { status: 204 })
    } })
    await client.eraseShoppingData()
  })
  test('usage reads are authenticated and do not submit a shopping question', async () => {
    const client = new ShoppingApiClient({ tokenProvider: createMockTokenProvider('existing'), customFetch: async (input, init) => {
      assert.ok(String(input).endsWith('/v1/auth/usage'))
      assert.strictEqual(init?.method, 'GET')
      assert.strictEqual(init?.body, undefined)
      return Response.json({ ai_requests: 3, ai_remaining: 47 })
    } })
    assert.strictEqual((await client.getOwnUsage()).ai_remaining, 47)
  })
  test('Mail settings and assistant calls stay authenticated and carry no Gmail credentials', async () => {
    const requests: Array<{ url: string; method?: string; body?: string; authorization: string | null }> = []
    const client = new ShoppingApiClient({ tokenProvider: createMockTokenProvider('existing'), customFetch: async (input, init) => {
      requests.push({ url: String(input), method: init?.method, body: init?.body as string | undefined, authorization: new Headers(init?.headers).get('Authorization') })
      if (String(input).endsWith('/v1/mail/connect') && init?.method === 'GET') return Response.json({ configured: true, connected: false, email: null, sending_enabled: false, state: 'disconnected', error_code: null })
      if (String(input).endsWith('/v1/mail/connect')) return Response.json({ authorization_url: 'https://accounts.google.com/o/oauth2/v2/auth?state=opaque' })
      return Response.json({ version: 1, status: 'completed', message: 'Observed Gmail messages.', result: { receipt_id: 'receipt-1', tool: 'list_recent_emails', status: 'observed', emails: [] }, activity: [] })
    } })
    assert.equal((await client.getMailConnection()).connected, false)
    assert.match((await client.startMailConnect()).authorization_url, /^https:\/\/accounts\.google\.com/)
    assert.equal((await client.assistMail('mail-1', 'check recent emails')).result?.receipt_id, 'receipt-1')
    assert.deepEqual(JSON.parse(requests[2].body || '{}'), { request_id: 'mail-1', message: 'check recent emails' })
    assert.ok(requests.every((request) => request.authorization === 'Bearer existing'))
    assert.ok(requests.every((request) => !/refresh_token|client_secret/.test(request.body || '') && !/refresh_token|client_secret/.test(request.url)))
  })
  test('packaged desktop JSON uses the trusted HTTP bridge and preserves 204 responses', async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'window')
    const calls: unknown[] = []
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { electronAPI: {
      requestBackend: async (data: unknown) => { calls.push(data); return { status: 204, headers: {}, body: '' } },
    } } })
    try {
      const response = await desktopFetch('http://localhost:8000/v1/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer token' } })
      assert.strictEqual(response.status, 204)
      assert.strictEqual(await response.text(), '')
      assert.strictEqual(calls.length, 1)
    } finally {
      if (original) Object.defineProperty(globalThis, 'window', original)
      else Reflect.deleteProperty(globalThis, 'window')
    }
  })
  function createMockTokenProvider(initialToken: string | null = null): TokenProvider & { tokens: string[] } {
    let currentToken = initialToken
    const tokens: string[] = []
    return {
      tokens,
      get: async () => currentToken,
      set: async (t: string) => {
        currentToken = t
        tokens.push(t)
      },
      clear: async () => {
        currentToken = null
      },
    }
  }

  test('bootstrapAuth retrieves token from /v1/auth/register when none is stored', async () => {
    const tokenProvider = createMockTokenProvider()
    let registerCalled = false

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith('/v1/auth/register')) {
        registerCalled = true
        assert.strictEqual(init?.method, 'POST')
        return new Response(
          JSON.stringify({
            access_token: 'test-bearer-token-123',
            token_type: 'bearer',
            expires_at: '2026-12-31T23:59:59Z',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const client = new ShoppingApiClient({
      baseUrl: 'http://test-backend:8000',
      customFetch: mockFetch,
      tokenProvider,
    })

    const token = await client.bootstrapAuth()
    assert.strictEqual(token, 'test-bearer-token-123')
    assert.strictEqual(registerCalled, true)
    assert.strictEqual(await tokenProvider.get(), 'test-bearer-token-123')

    // Second call should reuse cached token and NOT call register again
    registerCalled = false
    const token2 = await client.bootstrapAuth()
    assert.strictEqual(token2, 'test-bearer-token-123')
    assert.strictEqual(registerCalled, false)
  })

  test('createSession posts to /v1/sessions with Authorization header', async () => {
    const tokenProvider = createMockTokenProvider('existing-token-abc')
    let calledHeaders: Headers | undefined
    let calledBody: string | undefined

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith('/v1/sessions')) {
        calledHeaders = new Headers(init?.headers)
        calledBody = String(init?.body)
        return new Response(
          JSON.stringify({
            id: 'session-uuid-456',
            title: 'Shopping for shoes',
            created_at: '2026-10-22T12:00:00Z',
            updated_at: '2026-10-22T12:00:00Z',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const client = new ShoppingApiClient({
      baseUrl: 'http://test-backend:8000',
      customFetch: mockFetch,
      tokenProvider,
    })

    const session = await client.createSession({ title: 'Shopping for shoes' })
    assert.strictEqual(session.id, 'session-uuid-456')
    assert.strictEqual(session.title, 'Shopping for shoes')
    assert.strictEqual(calledHeaders?.get('Authorization'), 'Bearer existing-token-abc')
    assert.ok(calledBody?.includes('Shopping for shoes'))
  })

  test('sendMessage posts message and parses Idempotent-Replay header', async () => {
    const tokenProvider = createMockTokenProvider('auth-token-xyz')
    let requestedUrl = ''

    const mockFetch: typeof fetch = async (input, init) => {
      requestedUrl = String(input)
      const body = JSON.parse(String(init?.body))
      assert.strictEqual(body.text, 'Is this running shoe on sale?')
      assert.strictEqual(body.snapshot_id, 'snap-789')
      assert.ok(body.request_id.length > 0)

      return new Response(
        JSON.stringify({
          id: 'msg-101',
          session_id: 'session-uuid-456',
          role: 'assistant',
          content: 'Yes, it is discounted by 15%.',
          kind: 'answer',
          created_at: '2026-10-22T12:01:00Z',
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Idempotent-Replay': 'true',
          },
        }
      )
    }

    const client = new ShoppingApiClient({
      baseUrl: 'http://test-backend:8000',
      customFetch: mockFetch,
      tokenProvider,
    })

    const result = await client.sendMessage('session-uuid-456', {
      text: 'Is this running shoe on sale?',
      snapshotId: 'snap-789',
    })

    assert.ok(requestedUrl.endsWith('/v1/sessions/session-uuid-456/messages'))
    assert.strictEqual(result.message.id, 'msg-101')
    assert.strictEqual(result.message.content, 'Yes, it is discounted by 15%.')
    assert.strictEqual(result.isReplay, true)
  })

  test('sendMessage rejects empty message before sending', async () => {
    const client = new ShoppingApiClient()
    await assert.rejects(
      async () => {
        await client.sendMessage('session-1', { text: '   ' })
      },
      (err) => err instanceof ApiError && err.statusCode === 400
    )
  })

  test('createSnapshot ingests product snapshot and parses response', async () => {
    const tokenProvider = createMockTokenProvider('auth-token-xyz')

    const mockFetch: typeof fetch = async (input, init) => {
      const body = JSON.parse(String(init?.body))
      assert.strictEqual(body.retailer, 'amazon_in')
      assert.strictEqual(body.retailer_product_id, 'B09V3KXJPB')
      assert.strictEqual(body.price, 4999.0)

      return new Response(
        JSON.stringify({
          snapshot_id: 'snapshot-uuid-999',
          listing_id: 'listing-uuid-888',
          price_recorded: true,
          price_summary: {
            verdict: 'good_deal',
            lowest_price: 4999.0,
            observation_count: 5,
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const client = new ShoppingApiClient({
      baseUrl: 'http://test-backend:8000',
      customFetch: mockFetch,
      tokenProvider,
    })

    const response = await client.createSnapshot({
      retailer: 'amazon_in',
      retailer_product_id: 'B09V3KXJPB',
      title: 'Sony Wireless Headphones',
      price: 4999.0,
      availability: 'in_stock',
    })

    assert.strictEqual(response.snapshot_id, 'snapshot-uuid-999')
    assert.strictEqual(response.listing_id, 'listing-uuid-888')
    assert.strictEqual(response.price_recorded, true)
    assert.strictEqual(response.price_summary.verdict, 'good_deal')
  })

  test('authentication failure (401) throws AuthError and clears cached token', async () => {
    const tokenProvider = createMockTokenProvider('expired-token')

    const mockFetch: typeof fetch = async () => {
      return new Response(JSON.stringify({ detail: 'Token has expired' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const client = new ShoppingApiClient({
      baseUrl: 'http://test-backend:8000',
      customFetch: mockFetch,
      tokenProvider,
    })

    await assert.rejects(
      async () => {
        await client.createSession()
      },
      (err) => err instanceof AuthError && err.statusCode === 401
    )

    // Token must have been cleared from provider
    assert.strictEqual(await tokenProvider.get(), null)
  })

  test('not found error (404) throws NotFoundError', async () => {
    const tokenProvider = createMockTokenProvider('valid-token')

    const mockFetch: typeof fetch = async () => {
      return new Response(JSON.stringify({ detail: 'Session not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const client = new ShoppingApiClient({
      baseUrl: 'http://test-backend:8000',
      customFetch: mockFetch,
      tokenProvider,
    })

    await assert.rejects(
      async () => {
        await client.getSession('non-existent-session')
      },
      (err) => err instanceof NotFoundError && err.statusCode === 404
    )
  })

  test('rate limit error (429) throws RateLimitError', async () => {
    const tokenProvider = createMockTokenProvider('valid-token')

    const mockFetch: typeof fetch = async () => {
      return new Response(
        JSON.stringify({
          detail: { code: 'RATE_LIMITED', message: 'Daily limit exceeded' },
        }),
        { status: 429, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const client = new ShoppingApiClient({
      baseUrl: 'http://test-backend:8000',
      customFetch: mockFetch,
      tokenProvider,
    })

    await assert.rejects(
      async () => {
        await client.sendMessage('session-1', { text: 'Hello' })
      },
      (err) => err instanceof RateLimitError && err.statusCode === 429
    )
  })

  test('network failure throws NetworkError', async () => {
    const tokenProvider = createMockTokenProvider('valid-token')

    const mockFetch: typeof fetch = async () => {
      throw new TypeError('Failed to fetch: Connection refused')
    }

    const client = new ShoppingApiClient({
      baseUrl: 'http://test-backend:8000',
      customFetch: mockFetch,
      tokenProvider,
    })

    await assert.rejects(
      async () => {
        await client.createSession()
      },
      (err) => err instanceof NetworkError && !err.message.includes('Connection refused') && err.originalError instanceof TypeError
    )
  })

  test('AI event IDs and concurrency preconditions are preserved without automatic retries', async () => {
    const tokenProvider = createMockTokenProvider('valid-token')
    const calls: { path: string; body: unknown }[] = []
    const client = new ShoppingApiClient({ baseUrl: 'http://test-backend:8000', tokenProvider,
      customFetch: async (input, init) => {
        calls.push({ path: String(input), body: JSON.parse(String(init?.body)) })
        return new Response(JSON.stringify({ error: { code: 'VERSION_CONFLICT' } }), { status: 409 })
      },
    })
    const event = { event_id: 'stable-event', expected_version: 3, kind: 'cancel' as const }
    await assert.rejects(client.sendAiEvent('conversation-1', event), ApiError)
    assert.deepStrictEqual(calls, [{ path: 'http://test-backend:8000/v1/ai/conversations/conversation-1/events', body: event }])
  })

  test('unsupported site 403 preserves the valid identity token', async () => {
    const tokenProvider = createMockTokenProvider('valid-token')
    const client = new ShoppingApiClient({ tokenProvider, customFetch: async () =>
      new Response(JSON.stringify({ error: { code: 'UNSUPPORTED_SITE' } }), { status: 403 }) })
    await assert.rejects(client.getAiWork('owned-conversation'), ApiError)
    assert.strictEqual(await tokenProvider.get(), 'valid-token')
  })

  test('logout revokes server token before clearing the local vault', async () => {
    const tokenProvider = createMockTokenProvider('valid-token')
    let revoked = false
    const client = new ShoppingApiClient({ tokenProvider, customFetch: async (input, init) => {
      assert.ok(String(input).endsWith('/v1/auth/logout'))
      assert.strictEqual(init?.method, 'POST')
      assert.strictEqual(await tokenProvider.get(), 'valid-token')
      revoked = true
      return new Response(null, { status: 204 })
    } })
    await client.logout()
    assert.ok(revoked)
    assert.strictEqual(await tokenProvider.get(), null)
  })

  test('audio sends bounded raw media with stable event/version metadata', async () => {
    const tokenProvider = createMockTokenProvider('valid-token')
    const clip = new Blob(['synthetic'], { type: 'audio/webm' })
    const client = new ShoppingApiClient({ tokenProvider, customFetch: async (input, init) => {
      assert.ok(String(input).endsWith('/audio'))
      assert.strictEqual(init?.body, clip)
      const headers = new Headers(init?.headers)
      assert.strictEqual(headers.get('Content-Type'), 'audio/webm')
      assert.strictEqual(headers.get('X-Event-ID'), 'voice-event')
      assert.strictEqual(headers.get('X-Expected-Version'), '4')
      return new Response(JSON.stringify({ version: 5 }), { status: 200 })
    } })
    await client.sendAiAudio('conversation-1', 'voice-event', 4, clip)
    await assert.rejects(client.sendAiAudio('conversation-1', 'invalid', 4, new Blob()), ApiError)
  })

  test('account mode requires sign-in and does not bootstrap an anonymous identity', async () => {
    const tokenProvider = createMockTokenProvider()
    const client = new ShoppingApiClient({ tokenProvider, allowAnonymousRegistration: false,
      customFetch: async () => { throw new Error('Registration must not be attempted') } })
    await assert.rejects(client.bootstrapAuth(), AuthError)
    await tokenProvider.set('verified-access-token')
    assert.strictEqual(await client.bootstrapAuth(), 'verified-access-token')
  })

  test('capabilities are read with the current account token', async () => {
    const tokenProvider = createMockTokenProvider('verified-access-token')
    const client = new ShoppingApiClient({ tokenProvider, allowAnonymousRegistration: false,
      customFetch: async (input, init) => {
        assert.ok(String(input).endsWith('/v1/ai/capabilities'))
        assert.strictEqual(new Headers(init?.headers).get('Authorization'), 'Bearer verified-access-token')
        return Response.json({ authentication: 'oidc', provider: 'mock' })
      } })
    assert.strictEqual((await client.getAiCapabilities()).authentication, 'oidc')
  })

  test('speech result rejects obsolete playback versions', async () => {
    const tokenProvider = createMockTokenProvider('valid-token')
    const client = new ShoppingApiClient({ tokenProvider, customFetch: async () =>
      new Response('audio', { status: 200, headers: { 'X-Conversation-Version': '8' } }) })
    await assert.rejects(client.synthesizeAiSpeech('conversation-1', 7), ApiError)
  })

  test('shopping analysis submits typed observations without action retries', async () => {
    const tokenProvider = createMockTokenProvider('valid-token')
    let calls = 0
    const client = new ShoppingApiClient({ tokenProvider, customFetch: async (input, init) => {
      calls++
      assert.ok(String(input).endsWith('/v1/ai/analysis'))
      const body = JSON.parse(String(init?.body))
      assert.strictEqual(body.question, 'battery?')
      assert.strictEqual(body.budget, '2000')
      return Response.json({ status: 'no_evidence', answer: 'Capture a product' })
    } })
    assert.strictEqual((await client.analyzeShopping('battery?', [], { budget: '2000' })).status, 'no_evidence')
    assert.strictEqual(calls, 1)
    await assert.rejects(client.analyzeShopping('', []), ApiError)
    assert.strictEqual(calls, 1)
  })

  // --- Startup connectivity probe tests (GET /v1/auth/privacy) ---

  test('startup probe: resolves connected on a 200 response from /v1/auth/privacy', async () => {
    // No token provider — proves the probe requires no auth token.
    let calls = 0
    const client = new ShoppingApiClient({
      tokenProvider: createMockTokenProvider(), // null token
      customFetch: async (input, init) => {
        calls++
        const url = String(input)
        assert.ok(url.endsWith('/v1/auth/privacy'), `expected /v1/auth/privacy, got ${url}`)
        // The startup probe must NOT send an Authorization header.
        assert.strictEqual(new Headers(init?.headers).get('Authorization'), null,
          'startup probe must not send credentials')
        return Response.json({ operator_setup_complete: true, operator_name: null,
          contact_email: null, voice_output_provider: 'local', analysis_provider: 'local',
          legacy_analysis_provider: 'none', cloud_fallback_enabled: false,
          retention_cleanup: 'auto', retention_days: {}, deletion: 'manual' })
      },
    })
    // getPrivacyNotice must succeed and return the operator flag.
    const notice = await client.getPrivacyNotice()
    assert.strictEqual(notice.operator_setup_complete, true)
    assert.strictEqual(calls, 1, 'exactly one request on startup probe')
    // A second call should re-request (not cached) — consistent with current impl.
    await client.getPrivacyNotice()
    assert.strictEqual(calls, 2)
  })

  test('startup probe: throws NetworkError on fetch failure (backend unreachable)', async () => {
    const client = new ShoppingApiClient({
      tokenProvider: createMockTokenProvider(),
      customFetch: async () => { throw new TypeError('ECONNREFUSED') },
    })
    // getPrivacyNotice propagates as NetworkError when fetch throws.
    await assert.rejects(
      () => client.getPrivacyNotice(),
      (err) => err instanceof NetworkError,
      'unreachable backend must surface as NetworkError'
    )
  })

  test('startup probe: does not perform anonymous registration when analysisConsent is false', async () => {
    // Simulate the App.tsx mount-time call: getPrivacyNotice() must NEVER call /v1/auth/register.
    const registrationCalls: string[] = []
    const client = new ShoppingApiClient({
      tokenProvider: createMockTokenProvider(), // no token
      customFetch: async (input) => {
        const url = String(input)
        if (url.endsWith('/v1/auth/register')) {
          registrationCalls.push(url)
          return Response.json({ access_token: 'leaked-token', token_type: 'bearer', expires_at: '' }, { status: 201 })
        }
        // Simulate backend unavailable for any other path
        throw new TypeError('ECONNREFUSED')
      },
    })
    // Privacy notice fetch will fail (backend throws for /v1/auth/privacy), but must NOT touch /register.
    await assert.rejects(() => client.getPrivacyNotice(), NetworkError)
    assert.strictEqual(registrationCalls.length, 0,
      'startup probe must never trigger anonymous registration')
  })
})
