# Publication preparation checks — 29 November 2026

Prepared for a new private `RiyaGaur01/Saarthi-AI` repository. The owner chose to
publish manually. No GitHub authentication, repository creation, push, private
visibility verification or owner-access test was performed.

## Changes in this preparation task

- Root `.gitignore`: exclude environments, local recovery copies, dependencies,
  build output, logs, database/model data, private assessment output and unverified
  legacy audio recordings.
- Root `README.md`: current Windows/Chrome onboarding, real install/start/build
  commands, private provider/OAuth configuration, separate test database, safety
  limits and troubleshooting.
- `backend/.env.example` and `ai/.env.example`: placeholders and actual supported
  settings; mock/offline defaults. The real `.env` files were not edited.
- This report and `docs/PUBLICATION.md`: audit scope and manual publication steps.

No application source behavior, PostgreSQL contents, OAuth connection, installed
provider credentials, STT settings or working Inworld settings were changed.
Generated frontend builds were refreshed locally but are not committed.

## Security audit

Inspected 21 historical commits and 868 historical non-media blobs. Six historical
paths (example environment files and backup copies) contain database credential
values matching the current configured local password. This is a literal credential
match, not evidence of an exposed hosted API key. These old blobs are not carried
into the new repository. The original history and remote are untouched.

The separate publication tree has a fresh initial commit. Proposed source was
checked against configured secret values and known provider-token/private-key
patterns; no matches remain in the proposed tree. Database-password checks use
credential contexts rather than ordinary identifier substrings. Real environments,
logs, browser profiles, recordings, database dumps, models, backups and generated
bundles are excluded. Public UI images/videos and saved synthetic HTML/audio-metadata
fixtures remain. No raw personal audio recordings are included.

This is a bounded static audit, not a guarantee against unknown credential formats.
The original history is not certified safe to republish. If the matching historical
password was used beyond local development, review/rotate it separately; this task
did not change credentials. All audit output omits secret values.

## Checks actually executed

Existing installed environment: Python 3.11.9, Node 25.0.0, npm 11.6.2. No packages
were installed during preparation, so a fresh internet-dependent installation was
not exercised. npm's existing lockfile is included. The documented Node 24 path
matches the existing CI configuration; it was not separately tested locally.

- `python -m pip check` (backend directory): **PASS**, no broken requirements.
- `Settings(_env_file='backend/.env.example')`: **PASS**; mock runtime, Windows TTS,
  local voice/Gmail disabled and database port 5432. No connection/provider call.
- Database-free backend selection: **34 passed**, 2.61 seconds, exit 0.
- `npm test` (frontend directory): **267 passed, 0 failed**, 2 suites; reported
  test duration 15.42 seconds; exit 0.
- `npm run lint`: **PASS**, exit 0, **8 existing warnings**.
- `npm run build`: **PASS**, exit 0.
- `npm run build:extension`: **PASS**, exit 0; output `frontend/dist-extension`.
- `python -m ruff check ai backend`: **FAIL**, 872 existing findings across 112
  files, confirmed against the publication tree. No auto-fix was applied.
- `python -m pytest tests -q -p no:cacheprovider` (ai directory): **INCOMPLETE**,
  exceeded 180 seconds; no final count captured. The wrapper's Windows cleanup
  also timed out. The started session was interrupted; an elevated process check
  found no matching pytest/wrapper remaining. This is not a passing result.

The first backend command mistakenly selected the entire `test_mail_service.py`
with `--noconftest`: 34 passed and 34 **setup errors** because database fixtures
were intentionally unavailable. It did not run migrations. The corrected selection
below includes only database-free cases and passed all 34. Full database-backed
Mail/backend tests were deliberately not run under this task's no-migration rule.

## Reproduce the passing backend selection

From `backend/`, with the repository virtual environment installed:

```powershell
& ..\.venv\Scripts\python.exe -m pytest --noconftest -p no:cacheprovider `
  tests/unit/test_inworld_tts.py `
  tests/unit/test_voice_english_mode.py `
  tests/unit/test_mail_service.py::test_new_mail_skill_context_initializes_reply_state_before_flush `
  tests/unit/test_mail_service.py::test_mail_skill_rejects_disabled_configuration_before_database_lookup `
  tests/unit/test_mail_service.py::test_gmail_configuration_requires_all_server_side_values `
  tests/unit/test_mail_service.py::test_draft_create_and_update_keep_bearer_http_headers_separate_from_mime `
  tests/unit/test_mail_service.py::test_mail_html_body_is_cleaned_before_side_panel_delivery `
  tests/unit/test_mail_service.py::test_review_compose_places_grounded_subject_and_full_body_in_separate_fields `
  tests/unit/test_mail_service.py::test_compound_ask_compose_retains_review_and_punctuated_time `
  tests/unit/test_mail_service.py::test_mail_skill_normalizes_spoken_email_only_in_pending_compose `
  tests/unit/test_mail_service.py::test_new_compose_extracts_telling_recipient_and_action_and_professionalizes_meta_wording -q
```

The preparation run used the existing executable at
`C:\Users\hp\AppData\Local\Programs\Python\Python311\python.exe`, with hosted
provider/live-test switches disabled in the test process only.

## Unverified

No fresh Chrome, microphone, speaker, Gmail, retailer, Inworld or LLM request was
performed. No migrations, database mutations, OAuth reconnection, secret rotation,
or paid API calls were performed. Mocked tests do not demonstrate live service or
browser success. Fresh teammate dependency installation, database setup, provider
configuration and supervised browser smoke tests remain required. Existing CI may
fail on the documented lint findings or expose additional environment-specific
issues; do not describe this snapshot as fully CI-green.
