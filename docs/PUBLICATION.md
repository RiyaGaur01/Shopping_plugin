# Private repository handoff

The owner chose manual publication. No GitHub repository creation, authentication,
push or remote visibility verification was performed by this preparation task.
`https://github.com/RiyaGaur01/Saarthi-AI` is the intended destination, not evidence
that it exists.

## Source snapshot

Use `F:\Shopping-plugin-ai\.publication\Saarthi-AI`, the separate audited snapshot,
for the initial publication. The original checkout's `.git`, history, uncommitted
application changes, remote and private `.env` are preserved. Do not push the
original repository's history to the new destination.

The snapshot includes application source, dependency manifests/lockfile, migrations,
tests and synthetic fixtures, public visual assets, existing CI and developer
documentation. It excludes local credentials, real environments, backups, archives,
database/model files, dependencies, generated builds, logs, local assessment
outputs and unverified legacy audio recordings. See `PUBLICATION_CHECKS.md` for
the measured preparation results and limitations.

Safe example files deliberately default to mock reasoning, local Windows speech,
disabled voice input and disabled Gmail. They are onboarding templates; the original
developer's active configuration was not changed. Each teammate supplies their own
configuration and model files, and rebuilds the extension.

## Publish once, manually

Install GitHub CLI and sign in interactively; never paste tokens into chat:

```powershell
gh auth login --hostname github.com --web
gh api user --jq .login
Set-Location F:\Shopping-plugin-ai\.publication\Saarthi-AI
git status --short
git branch --show-current
git log -1 --oneline
gh repo view RiyaGaur01/Saarthi-AI
```

The authenticated owner must be `RiyaGaur01`, the branch must be `main`, and the
tree must be clean. If `repo view` succeeds, **stop**: the target already exists.
If it fails for authentication, network or permissions, resolve that failure first;
failure alone is not proof of absence. Only after confirming the name is available:

```powershell
gh repo create RiyaGaur01/Saarthi-AI --private --source=. --remote=origin --push
gh repo view RiyaGaur01/Saarthi-AI --json nameWithOwner,isPrivate,defaultBranchRef,url
git rev-parse HEAD
git ls-remote origin refs/heads/main
```

Verify `isPrivate` is true, `defaultBranchRef.name` is `main`, and the remote main
hash equals local HEAD. If creation fails because the name exists, stop; do not
reuse, delete, force-push or overwrite it. No force push is needed. Do not add
credentials as GitHub Actions secrets for this initial offline CI run.

Existing Actions can run automatically on push, using synthetic fixtures and an
isolated CI database. They may report existing failures documented in the checks
report. They must never be pointed at the original developer's database.

Invite teammates in Settings → Collaborators, have them accept, then follow the
root README with their own database, environment, provider accounts and OAuth setup.

## Audit limits

The local audit compares proposed source and historical text blobs against configured
secret values, known provider-token patterns, credential-bearing URLs and excluded
file classes. It is not a guarantee against every unknown secret format. Binary
media cannot be verified as text; unverified audio is omitted. Public UI image/video
assets are retained. No production secret values appear in the audit report.

Do not attach the ignored publication workspace, logs, original history or local
environment to the new repository. If a genuine credential is later found in prior
history, rotate it separately; a clean snapshot does not erase an earlier disclosure.
