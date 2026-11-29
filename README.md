# Saarthi AI

Saarthi is a development-stage, voice-first Chrome Manifest V3 assistant with a React Side Panel and floating retailer orb. An authenticated service worker connects to a FastAPI backend and PostgreSQL. The Python `shopping_ai` package provides conversation state, validated plans and provider adapters; browser actions and Mail operations return evidence receipts.

## What is implemented

- Typed and opt-in voice conversations share the runtime. Local Faster-Whisper transcribes audio; Windows speech or explicitly configured Inworld produces responses. End Session stops capture/playback. No default wake-word monitoring.
- Supported shopping operations include consent-scoped retailer search, observed product extraction, product selection and bounded navigation. A loaded page is not proof of a verified offer. Retailer layout changes can break adapters.
- Gmail OAuth, account status, read/search, thread context and unsent draft operations exist. Visible composition uses guarded Gmail DOM interaction. Sending is disabled. Each teammate must connect their own account; no tokens or inbox data ship here.
- Reasoning can use mock, local or a configured compatible hosted provider. Mock mode is limited deterministic behavior, not a real LLM. Browser permissions, tool authorization and deterministic validation still apply with a model.

The original user verified an Inworld `inworld-tts-2-flash` / `Manoj` / `0.88` greeting in Chrome. That does not verify a new installation, all retailer layouts, Gmail composition, or Hindi recognition. English is the current STT default; `hi` and `auto` are explicit alternatives. Cross-site comparisons require separate authorization and actual evidence. Do not treat this as a production-ready or autonomous purchasing system.

## Repository map

- `frontend/extension/`: Side Panel, orb, MV3 worker and packaging.
- `frontend/src/`: shared services and optional web/Electron UI.
- `frontend/tests/`: Node tests, simulated Chrome APIs and saved fixtures.
- `backend/app/`: FastAPI, authentication, durable runtime, Mail and speech.
- `backend/alembic/`: existing PostgreSQL migrations.
- `backend/tests/`: database-free unit tests and separate PostgreSQL integration tests.
- `ai/src/shopping_ai/`, `ai/tests/`: core contracts, reasoning and tests.
- `ai/assessments/`, `frontend/benchmarks/`, `frontend/wakeword-prototype/`: isolated synthetic evaluation/prototype sources; not production wake-word functionality.

Older component READMEs contain historical implementation notes and test counts. Use this root guide for current onboarding. Real environments, database contents, models, diagnostic logs, generated bundles and unverified legacy demo audio recordings are excluded. The optional legacy audio demo therefore has no bundled recordings; the current Chrome voice flow synthesizes its audio.

## Windows prerequisites

- Git; Chrome 116 or newer (a current stable Chrome is preferable).
- Python 3.11, including `venv` and pip. The original machine uses Python 3.11.9.
- Node.js 24, matching the existing CI configuration, and npm. The original installed runtime is Node 25.0.0 / npm 11.6.2. Use `npm ci` with the committed lockfile; do not regenerate it casually.
- PostgreSQL 17 and its `psql`, `pg_isready`, `createuser` and `createdb` tools. Add your installation's `bin` directory to PATH. The original cluster uses PostgreSQL 17.2.
- Optional local STT: install the `voice` extra and obtain a compatible, licensed CTranslate2 Faster-Whisper model directory. Model weights are not in Git and are not downloaded by the application.

Windows speech uses installed Windows voices. Non-Windows local TTS parity is not established. Hosted providers require each developer's own account and may cost money.

## Clone and install

Once the owner has created the **private** repository and invited you:

```powershell
git clone https://github.com/RiyaGaur01/Saarthi-AI.git
Set-Location Saarthi-AI
py -3.11 -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -e './ai[dev,chat,speech,gemini]' -e './backend[dev,voice]'
Copy-Item backend/.env.example backend/.env
```

Run `Copy-Item` only when `backend/.env` does not already exist. Edit it locally, never in a shared screenshot or issue. Python dependencies are range-constrained, not fully locked; `frontend/package-lock.json` locks npm dependencies.

The example defaults to mock reasoning, Windows TTS, disabled local voice and disabled Gmail. It makes no hosted provider calls by itself. Do not copy another developer's database password, OAuth configuration, refresh token, encryption key or provider credentials. Never put secrets in `frontend/`, `VITE_*` settings, browser storage exports or commits.

## Your own PostgreSQL database

Use your own local instance. Find the service installed on **your** machine:

```powershell
Get-Service '*postgres*'
# If stopped, run an elevated PowerShell and start only the verified service:
# Start-Service -Name '<the service name returned above>'
pg_isready -h 127.0.0.1 -p 5432 -t 5
```

On a new teammate installation, an administrator can create an application role and empty databases with interactive password prompts:

```powershell
createuser -h 127.0.0.1 -p 5432 -U postgres --pwprompt saarthi
createdb -h 127.0.0.1 -p 5432 -U postgres --owner=saarthi saarthi
createdb -h 127.0.0.1 -p 5432 -U postgres --owner=saarthi saarthi_test
psql -h 127.0.0.1 -p 5432 -U saarthi -d saarthi -W -c 'SELECT 1;'
```

Do not run creation commands against existing databases. Set `DATABASE_URL` and `DIRECT_DATABASE_URL` in `backend/.env` to your own SQLAlchemy `postgresql+psycopg://` URL on port 5432; percent-encode special characters in the URL password. `TEST_DATABASE_URL` must point at your **separate disposable** database ending in `_test`.

Only after checking that the URL targets your own intended database, apply the existing schema on a fresh setup:

```powershell
Set-Location backend
& ..\.venv\Scripts\python.exe -m alembic upgrade head
```

This is an onboarding instruction, not an action performed during repository preparation. Never reset, recreate, or initialize the original developer's cluster. On that machine the existing cluster was identified at `F:\pgsql\data`, with binaries at `F:\pgsql\pgsql\bin`; it is separate from this repository. Confirm its identity before any administrative operation. A Git clone does not contain it.

## Start FastAPI from the backend directory

From the cloned repository root:

```powershell
Set-Location backend
& ..\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

On the original machine, the equivalent existing-Python command is:

```powershell
Set-Location F:\Shopping-plugin-ai\backend
& 'C:\Users\hp\AppData\Local\Programs\Python\Python311\python.exe' -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

The settings loader reads `.env` relative to the working directory. Starting from the project root can silently select defaults instead of `backend/.env`. Keep the terminal running. In a second terminal:

```powershell
Invoke-RestMethod http://127.0.0.1:8000/health -TimeoutSec 5
Invoke-RestMethod http://127.0.0.1:8000/health/ready -TimeoutSec 10
```

`/health` alone does not establish database or AI readiness. A wrong migration revision must be investigated, not bypassed. Configuration/provider readiness does not prove hosted connectivity.

Development uses the existing `AUTH_MODE=anonymous` registration flow, which issues a normal backend bearer identity to the extension. It is not an instruction to disable authentication. Do not expose this development backend to the internet. OIDC and operator configuration are separate deployment work.

For existing queued background jobs, an optional separate terminal, also in `backend/`, runs:

```powershell
& ..\.venv\Scripts\python.exe -m app.ai.worker --interval 2 --limit 20
```

The legacy `START_PROJECT.ps1` is machine-specific and starts optional desktop/background components. It is not the portable teammate startup command. `compose.yaml` is an alternative development stack that automatically runs migrations in its own PostgreSQL volume; do not use it against the original cluster or as a connectivity diagnostic.

## Build and load the Chrome extension

From the repository root:

```powershell
Set-Location frontend
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run lint
npm run build:extension
```

The extension build does not require Electron's binary. The optional desktop app needs its separate Electron setup; it is outside this Chrome onboarding path.

In Chrome open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select `<clone>\frontend\dist-extension`. Pin Saarthi and use its toolbar Side Panel, including on New Tab. An ordinary content script cannot appear on `chrome://` pages. Retailer orbs are injected only on declared matching sites. After rebuilding, press Reload on the extension card and refresh existing retailer tabs.

The manifest is generated by `frontend/extension/package.mjs`; do not hand-edit generated output. It grants loopback `http://127.0.0.1:8000/*` and specific Gmail/retailer hosts, plus `sidePanel`, `activeTab`, `tabs`, `scripting`, `storage`, and `webNavigation`. Do not broaden permissions to fix a setup error. There is no frontend secret configuration requirement.

Optional web build: `npm run build`. Optional development UI: `npm run dev` on port 7319; this is not a substitute for Chrome extension API testing.

## Enable voice deliberately

1. Install `backend[voice]` as above. Place your compatible Faster-Whisper model outside Git. Set `AI_LOCAL_STT_MODEL_PATH` to that local directory (containing `model.bin` and its tokenizer/configuration files), `AI_LOCAL_VOICE_ENABLED=true`, and `AI_LOCAL_STT_LANGUAGE=en`. The implementation uses CPU/int8. Do not point it at arbitrary model formats.
2. For local Windows speech, keep `AI_VOICE_OUTPUT_PROVIDER=windows`.
3. To use Inworld, privately set `INWORLD_API_KEY`, `AI_VOICE_OUTPUT_PROVIDER=inworld`, `INWORLD_TTS_MODEL=inworld-tts-2-flash`, `INWORLD_VOICE_ID=Manoj`, and `INWORLD_SPEED=0.88`. Voice availability depends on your provider account. Restart FastAPI. This sends reply text to Inworld and consumes credits; do not enable it for automated tests.
4. Start one voice session in the Side Panel, explicitly allow microphone access, and listen for “Hello, I'm Saarthi. How may I help you?” Speak a short command, verify the actual transcript/action and automatic return to listening, then End Session and check the microphone indicator turns off.

Authenticated routes are `GET /v1/ai/voice/status`, `POST /v1/ai/voice/transcribe`, and `POST /v1/ai/voice/synthesize`. Use the extension's established bearer flow; do not paste bearer tokens into issues. Status checks do not synthesize speech. STT is local; Inworld output is hosted. Windows TTS remains selectable if Inworld fails; this does not promise automatic fallback in every frontend path. Restart after changing provider. Piper is not configured by this repository.

## Optional reasoning and Gmail configuration

For hosted reasoning, explicitly select `AI_RUNTIME_PROVIDER=chat` and supply `AI_REASONING_ENDPOINT`, `AI_REASONING_MODEL`, and `AI_REASONING_API_KEY` server-side. The adapter expects compatible chat-completions structured output; response mode/token parameter must match your provider. Keeping `mock` requires no key. `local` uses the configured local endpoint/model and defaults to deterministic fallback. Live diagnostic/benchmark switches stay disabled unless separately authorized. Keep `AI_MAIL_WRITING_ENABLED=false` until you consent to transmitting email context to a hosted writer.

For Gmail, create your own Google Cloud project with Gmail API enabled, configure the OAuth consent screen (including your test user when applicable), and create a Web Application OAuth client. Register the exact redirect URI:

```text
http://127.0.0.1:8000/v1/mail/oauth/callback
```

Set `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REDIRECT_URI`, a private persistent `GMAIL_TOKEN_ENCRYPTION_KEY`, and then `GMAIL_ENABLED=true`. Generate your own Fernet key locally and store it only in `.env`/your secret manager. Do not change this key casually after connecting: existing encrypted tokens depend on it. The implemented scopes are `gmail.readonly` and `gmail.compose`; the latter enables drafts, although application sending remains disabled. OAuth uses state/PKCE. Connect through Side Panel account settings and explicitly authorize each workflow. A backend restart should retain database-backed credentials with the same encryption key. Never share real email fixtures or tokens in Git.

## Automated checks without hosted calls or database migrations

From `backend/`:

```powershell
& ..\.venv\Scripts\python.exe -m pip check
& ..\.venv\Scripts\python.exe -m pytest --noconftest -p no:cacheprovider tests/unit/test_inworld_tts.py tests/unit/test_voice_english_mode.py -q
```

From the repository root:

```powershell
& .\.venv\Scripts\python.exe -m pytest ai/tests -q
```

From `frontend/`: `npm test`, `npm run lint`, `npm run build`, `npm run build:extension`.

Normal AI/backend tests force mock/fake providers. Never set `SAARTHI_ALLOW_LIVE_PROVIDER_TESTS=true` for ordinary testing. The backend's normal `tests/conftest.py` **automatically migrates the configured `_test` database**; only run the full backend suite after explicitly setting up that isolated test database. The database-free command above deliberately skips that fixture. Mock tests do not establish live Gmail, Chrome, microphone, retailer or hosted-model correctness. Existing GitHub Actions use their own CI database and may report pre-existing lint/test failures.

## Troubleshooting

- Port 8000 occupied: `Get-NetTCPConnection -LocalPort 8000 -State Listen`; inspect the owning process before stopping anything. Never kill all Python processes. Confirm the server's working directory is `backend/`.
- Port 5432 unavailable: inspect the verified PostgreSQL service/cluster and `pg_isready`. Do not initialize another cluster, change passwords, or redirect the app to port 5433 just to hide the failure.
- Health is green but requests time out: check `/health/ready`, database connectivity/migration head, runtime enablement and provider selection. Do not lengthen timeouts before finding the dependency failure.
- Microphone off or voice not ready: verify local model path/dependency, explicit permission, voice status, selected output provider and local backend. English-only recognition is configurable, not multilingual accuracy verification.
- Inworld 401/429/timeout: inspect sanitized error category, key availability, account quota and connectivity. Do not repeatedly synthesize or expose headers. Select Windows output locally if appropriate.
- Gmail configuration/403 failure: inspect the sanitized reason, exact redirect, test-user permissions and Gmail API project. Do not weaken OAuth state checks or broaden scopes without evidence.
- Retailer/Gmail DOM failure: capture content-free diagnostics, stop the action, and retest the current layout under supervision. No claim of success without verified receipts.

## Team collaboration

The owner invites teammates through repository **Settings → Collaborators → Add people** (access depends on GitHub account/organization policy). Teammates accept their invitation and use their own authenticated Git client. Work on branches and open pull requests. Before committing, inspect `git diff --cached` and `git status --ignored`; `.gitignore` does not remove already-tracked secrets. Never commit `.env`, databases, models, logs, browser profiles, recordings, generated bundles or credentials.

Checklist: access granted → clone → install dependencies → configure own database → apply existing schema deliberately → start backend from `backend/` → check health/readiness → build/load extension → configure optional providers/OAuth individually → supervised typed/voice test. See `docs/PUBLICATION.md` for the clean snapshot and manual first-publish procedure.
