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

After accepting your invitation to the private repository:

```powershell
git clone https://github.com/RiyaGaur01/Shopping_plugin.git
Set-Location Shopping_plugin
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

## Chrome Extension (Plugin) Setup — Local Testing

### 1. Prerequisites

Install Google Chrome (minimum version 116), Git, Node.js 24 and npm. Check `node --version` and `npm --version` in PowerShell. Node 24 matches this repository's CI. Complete the Python, virtual environment and PostgreSQL setup above before using backend features. Each laptop needs its own running backend and database.

### 2. Clone the repository

Accept the private repository invitation and authenticate your Git client, then run:

```powershell
git clone https://github.com/RiyaGaur01/Shopping_plugin.git
Set-Location Shopping_plugin
```

If you already cloned it during backend setup, reuse that directory. The commands below use this clone; they do not depend on the original developer's drive or installation paths. Open separate PowerShell terminals for the backend and frontend.

### 3. Install frontend dependencies

From the clone root:

```powershell
Set-Location frontend
npm ci --ignore-scripts --no-audit --no-fund
```

Use npm with the committed `frontend/package-lock.json`. `npm ci` installs locked dependencies; do not delete or regenerate the lockfile to hide an installation error. Ignoring installation scripts avoids downloading the optional Electron runtime, which the Chrome extension does not need. The optional desktop app has separate setup requirements.

### 4. Build the Chrome extension

From `frontend/`:

```powershell
npm run build:extension
if ($LASTEXITCODE -ne 0) { throw 'Extension build failed; inspect the error above.' }
Test-Path .\dist-extension\manifest.json
Get-Item .\dist-extension\manifest.json
```

`Test-Path` must return `True`. The build compiles TypeScript, builds the Side Panel with Vite, bundles the worker with esbuild, and runs `extension/package.mjs` to generate the MV3 manifest and copy content scripts. Output is **`frontend/dist-extension`**, including `manifest.json`, `worker.js`, `extension/sidepanel.html` and supporting assets. Generated output is ignored by Git and must be built locally. Do not edit the generated manifest.

Optional checks from the same directory: `npm test` and `npm run lint`. `npm run build` builds the web UI, not the Chrome extension; `npm run dev` serves the optional web UI on port 7319.

### 5. Load Saarthi in Google Chrome

1. Open `chrome://extensions` in Chrome's address bar.
2. Enable **Developer mode** in the top-right corner.
3. Click **Load unpacked**.
4. Select `<your clone>\frontend\dist-extension`, the folder directly containing `manifest.json`. Do not select `frontend`, `extension`, or the repository root.
5. Confirm **Saarthi Shopping Copilot** appears and is enabled. Inspect its Errors button if Chrome reports a loading failure.
6. Open Chrome's puzzle-piece Extensions menu and pin Saarthi. Click the pinned icon to open its Side Panel.

The toolbar Side Panel can launch from New Tab. Retailer floating orbs appear only on supported webpages; an ordinary content script cannot appear on `chrome://` pages. Keep only the intended Saarthi installation enabled to avoid opening an older copy.

### 6. Connect to the local backend

In a separate terminal, navigate to your clone root, then run:

```powershell
Set-Location backend
& ..\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Keep this terminal open. Starting from `backend/` is essential because the settings loader reads `.env` from the working directory. In another terminal:

```powershell
Invoke-RestMethod http://127.0.0.1:8000/health -TimeoutSec 5
Invoke-RestMethod http://127.0.0.1:8000/health/ready -TimeoutSec 10
```

The health URL can also be opened in Chrome. `/health` alone does not prove database readiness; check `/health/ready` too. Follow the database section above if readiness fails.

The extension worker sends authenticated requests to **`http://127.0.0.1:8000`**, already included in its manifest host permissions. No frontend API key or `.env` is required. Use this backend address and port rather than changing extension code or broadening permissions. `localhost` and `127.0.0.1` refer to **each teammate's own computer**, not the original developer's server. Keep the existing development registration/bearer flow; do not bypass authentication.

### 7. Configure credentials safely

From the clone root, create your private backend configuration only if it is missing:

```powershell
if (-not (Test-Path backend/.env)) {
    Copy-Item backend/.env.example backend/.env
}
```

Edit `backend/.env` locally and restart FastAPI after changes. Never commit `.env`, place real keys in README or extension JavaScript, or share authorization headers. Use your own credentials and database; the example contains placeholders.

- **STT remains Faster-Whisper.** Install the backend `voice` extra, obtain compatible local model files, set `AI_LOCAL_STT_MODEL_PATH`, `AI_LOCAL_VOICE_ENABLED=true`, and `AI_LOCAL_STT_LANGUAGE=en`. See “Enable voice deliberately” below. No model weights are included in Git.
- **Speech output:** the example selects local Windows speech. For Inworld, supply your private `INWORLD_API_KEY`, select `AI_VOICE_OUTPUT_PROVIDER=inworld`, and use `INWORLD_TTS_MODEL=inworld-tts-2-flash`, `INWORLD_VOICE_ID=Manoj`, `INWORLD_SPEED=0.88`. Account access is required; synthesis sends reply text and may consume credits.
- **Gmail:** optional. Follow “Optional reasoning and Gmail configuration” below to enable Gmail API, configure your OAuth Web client, exact callback URI and persistent token encryption key. Then use **Gmail account → Connect Gmail** in the Side Panel. Gmail sending remains disabled.
- **Reasoning:** mock mode needs no hosted key and has limited capabilities. A real model requires the separately documented backend configuration. Do not enable live benchmarks or hosted email-context processing merely for setup.

### 8. Test Saarthi

After backend readiness and voice configuration succeed:

1. Open the Side Panel through the pinned Saarthi icon.
2. Click **Talk to Saarthi** or its avatar to start a voice session. Explicitly allow microphone access when Chrome asks; allow Windows microphone access to desktop apps if required.
3. In a fresh session, confirm the transcript and audible greeting: “Hello, I'm Saarthi. How may I help you?”
4. Wait for **Microphone on — Listening** after the greeting. The microphone should be off while Saarthi speaks.
5. Say “I want a toy car under 200 rupees,” then select Amazon when asked. Review and explicitly allow the site-scoped research proposal. After a real results page is observed, try “Scroll down” and verify actual scrolling. Do not treat a proposal or spoken confirmation as proof of execution.
6. Confirm the spoken reply finishes and listening resumes. If recognition fails, use typed input to diagnose separately; do not claim voice success from typed input.
7. Click **End session** and check that playback stops and the microphone indicator turns off.

Retailer actions need site access and explicit consent. Gmail needs separate OAuth authorization. Inworld and hosted reasoning need their own credentials. Mocked tests cannot verify live Chrome, microphone quality, Gmail or retailer layouts. Do not use purchases or email sending as an initial smoke test.

### 9. Troubleshooting

- **Extension does not appear:** confirm Developer mode is enabled, Load unpacked completed, and the selected folder directly contains `manifest.json`. Check the Chrome error message and whether browser policy blocks unpacked extensions.
- **`manifest.json` is missing:** run `npm run build:extension` from `frontend/` and inspect its exit status. `npm run build` produces a different output. Do not create a dummy manifest.
- **Build fails:** confirm Node/npm versions and the working directory, run the locked dependency installation above, and read the first compiler/build error. Do not load stale output as if the build succeeded or delete the lockfile as a workaround.
- **Side Panel does not open:** enable and pin the correct extension, click its toolbar icon, and check extension Errors/service-worker diagnostics. Confirm a supported Chrome version; the generated manifest points to `extension/sidepanel.html`. Do not expect an orb on New Tab.
- **Backend is unreachable:** open both health URLs, confirm the terminal is running from `backend/` on `127.0.0.1:8000`, and check `Get-NetTCPConnection -LocalPort 8000 -State Listen`. Identify an occupying process before stopping anything. Do not disable firewall protection globally.
- **Database connection fails:** check your PostgreSQL service, `pg_isready -h 127.0.0.1 -p 5432 -t 5`, and your private database URLs. Follow the existing database instructions; do not reset a cluster, recreate existing data or bypass migration readiness.
- **Microphone permission denied:** re-enable the permission for the requesting extension/origin in Chrome's microphone settings (`chrome://settings/content/microphone`), select the intended device, and check Windows Settings → Privacy & security → Microphone. Start again explicitly; never enable hidden recording.
- **No speech output:** check Windows volume/output device, whether Chrome is muted, and backend voice readiness. Click the voice control to provide a playback user gesture. Check the selected TTS provider and sanitized backend errors; a visual transcript does not establish audible playback.
- **Inworld is not configured:** set your own backend key and the model/voice/speed settings above, then restart FastAPI from `backend/`. For 401, quota or connectivity errors, inspect the sanitized category and account access without repeatedly synthesizing. Select `AI_VOICE_OUTPUT_PROVIDER=windows` and restart if you intentionally want local speech instead; this does not change STT.
- **Changes are invisible after rebuilding:** reload the correct extension card, close/reopen the Side Panel, and refresh existing retailer/Gmail tabs. Check that Chrome loaded this clone's `dist-extension`, not another checkout. Do not clear OAuth/browser storage as a routine refresh step.

### 10. Updating after new GitHub commits

End any active voice/browser task first. From your clone root, review local changes before pulling; commit or preserve your work rather than discarding it:

```powershell
git status --short
git pull --ff-only origin main
Set-Location frontend
npm ci --ignore-scripts --no-audit --no-fund
npm run build:extension
if ($LASTEXITCODE -ne 0) { throw 'Extension build failed; do not reload stale output.' }
Test-Path .\dist-extension\manifest.json
```

Stop if pull reports conflicts/diverged history or dependency installation fails; resolve the reported issue before continuing. In `chrome://extensions`, click **Reload** on Saarthi, reopen the Side Panel and refresh relevant webpage tabs. Restart FastAPI from `backend/` when backend source or private configuration changes. Review release/setup instructions for dependency or schema changes; do not automatically run migrations against an existing database. Keep your private `.env` intact.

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

Checklist: access granted → clone → install dependencies → configure own database → apply existing schema deliberately → start backend from `backend/` → check health/readiness → build/load extension → configure optional providers/OAuth individually → supervised typed/voice test. The files in `docs/PUBLICATION*.md` record the earlier snapshot preparation; their proposed repository name and first-publication status are historical. Use this README and the current `Shopping_plugin` remote for teammate setup.
