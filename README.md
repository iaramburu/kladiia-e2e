# kladiia-e2e

End-to-end tests (Playwright) of the critical flows of Kladiia: sign-in and sign-out, protected routes and permissions by role.

**They never run against production, nor against any deployed environment.** Each run brings a whole Kladiia up with Docker (`env/compose.yml`: PostgreSQL, Redis,
Keycloak, Mailpit, a proxy, the API and the three sites), tests it and destroys it with its data. The only addresses are `e2e.test` (the web, as the domain itself in production) and `*.e2e.test`, fixed in
`src/config/env.ts`: there is no variable that points the tests somewhere else.

The images of the sites are built apart for this, with those addresses (`e2e-<commit>` and `e2e-main`, made by the CI of each repository). The images that go to
production cannot be used here: their addresses are inside them.

## What is tested

| File | Tag | |
| :--- | :--- | :--- |
| `tests/auth.setup.ts` | | creates the accounts and signs each one in once (`.auth/`) |
| `tests/login.spec.ts` | `@auth` | sign-in, wrong password, protected routes without a session, 401 of the API, sign-out |
| `tests/rbac.spec.ts` | `@rbac` | what each role sees in the back office, direct addresses, and what the API refuses |
| `tests/isolation.spec.ts` | `@privacy` | one customer cannot see, change or delete what is another's |
| `tests/erasure-traces.spec.ts` | `@privacy` | what is left in the databases after an erasure, append-only trail, image metadata, sign-out, signed-in devices |
| `tests/legal.global.ts` | `@privacy` | who manages the legal documents, published ones are public and frozen |
| `tests/personal-data.spec.ts` | `@privacy` | copy of the data, erasure by the person and by an administrator, what the audit keeps |
| `tests/policies.global.ts` | `@privacy` | a published policy must be accepted, and again with each version |

`*.global.ts` changes the whole environment (project `global`) and runs after everything else. After it, run `npm run env:down` before a new local run if you want a clean state.

Accounts (`src/config/roles.ts`): `customer`, `superAdmin`, `support`, `auditor`, `noAccess`. The back office asks for an authenticator app (the code is computed
from a key made in each run); a customer gets the code by e-mail, read from Mailpit. The two-step verification is never switched off.

`SECTIONS` in that file mirrors `RoleCatalog.java` and the routes of the back office: change them together.

## Locally

Needs Docker, Node 26 and the repository `kladiia-backend` next to this one.

```bash
npm ci && npx playwright install chromium
cp .env.example .env          # set E2E_SECRET
npm run env:up && npm run env:wait
npm test                      # or: npx playwright test --ui   /   --headed   /   --grep @rbac
npm run env:down              # destroys the environment and its data
```

It uses its own ports (8443, 18025, 18180), so the development stack can keep running. `.env.example` explains every variable.

The `e2e-main` images are in GHCR (`docker login ghcr.io`). To test your own code instead, build them with the tag `e2e-local` and set the four `*_TAG`:

```bash
docker build -t ghcr.io/iaramburu/kladiia-backend:e2e-local ../kladiia-backend
# frontend (port 3000), admin (3001, client kladiia-admin) and web (3002)
docker build -t ghcr.io/iaramburu/kladiia-frontend:e2e-local --build-arg PORT=3000 --build-arg NEXT_PUBLIC_OIDC_CLIENT_ID=kladiia-frontend \
  --build-arg NEXT_PUBLIC_API_URL=https://api.e2e.test --build-arg NEXT_PUBLIC_SITE_URL=https://e2e.test --build-arg NEXT_PUBLIC_APP_URL=https://app.e2e.test ../kladiia-frontend
```

## GitHub: what to set up once

| Where | What |
| :--- | :--- |
| `kladiia-e2e` → Settings → Secrets → Actions | `KLADIIA_READ_TOKEN`: fine-grained token, only the repository `kladiia-backend`, permission **Contents: read** |
| Each package `kladiia-backend`, `-frontend`, `-admin`, `-web` → Package settings → Manage Actions access | add the repository `kladiia-e2e` with **Read** |

No other secret: the passwords of each run are made in the run.

## Running it by hand

*Actions → E2E → Run workflow*: tick the categories to run (the tags of the tests, `@plans`, `@auth`…); with nothing ticked everything runs. It uses the `e2e-main` images.

It all runs in one job, so that only one environment is started and paid for. A new tag needs its checkbox in `e2e.yml`.

The CI of each repository publishes the images `e2e-main` on `main` but does not ask for a run: the tests are run only by hand, to spend no minutes unasked.

## What the summary says is tested

The summary of every run starts with **Qué se prueba**: the tests grouped by area, each with its result, and under every area what is **todavía sin probar**.
The areas, what each one is about and the pending lists are in `src/coverage.ts`. When you write a test, add its file to an area (else it shows as *Not classified*),
and when something pending gets its test, take its line out of `pending`.
The titles of the tests are in English, as the code; their Spanish text for the summary is in `src/titulos.ts` (one that is not there shows in English): add the translation with every new test.

## When a run fails

The summary of the run has, for each failed test, the error, the step, the last address, the failed responses and console errors, the files to look at and the
command that reproduces it: it is written to be pasted into Claude. The artifact (7 days) holds the HTML report, traces, screenshots, videos and the logs of the
environment. They hold the passwords of that run, which die with it.

Only the latest run goes on: starting one cancels the one in progress.

## The clock of the environment

The backend of the environment reads the seconds it is ahead from `env/.clock/offset` (`KLADIIA_CLOCK_OFFSET_FILE`, written at zero by `env:up`); `src/data/clock.ts` moves it (`withDaysAhead(days, use)` puts it back afterwards). The nightly purges run every 5 seconds there (`KLADIIA_RETENTION_CRON`) but use the database clock, so those tests backdate rows. `tests/session.global.ts` shortens the lifetimes of the Keycloak sessions for a few minutes and runs with the global tests.

The database moves with it when a test asks (`withDaysAhead(days, use, true)`): its image (`env/postgres`) preloads libfaketime and reads `env/.clock/faketime`, so `now()`, the purges and the triggers of the database see the years go by. `tests/retention.global.ts` uses it for the audit trail (2 and 6 years) and the proof of the policies accepted by an erased account (5 years); it runs with the global tests because a purge of years leaves no trail of what the others did.

## The AI provider of the environment

`env/fakeai` is a stand-in for the Anthropic API (`POST /v1/messages`) with canned answers (the plan of the work, the turn of the chat, plain text for the rest); the backend points at it (`SPRING_AI_ANTHROPIC_BASE_URL`) with a key that is not real. `GET /_stats` (published on 127.0.0.1:18089) says how many requests it got, so a test can prove that the model was or was not asked (`tests/ai.spec.ts`). It says nothing about the quality of a real model.

## The backups of the environment

The service of the backups of production (`deploy/operations`, target `backup`) runs here with `BACKUP_TARGET=/backups`, a folder of the environment (any remote of rclone is valid), the restore delay at one minute and the mail going to Mailpit. `tests/backups.spec.ts` makes a copy and tries it; `tests/backups.global.ts` restores one for real (it replaces every database, so it runs with the global tests) after signing in again with the second factor, which a restore demands. By default the target is that folder.

### Google Drive for the copies (optional)

With the secret `E2E_DRIVE_RCLONE_CONF` (and optionally the variable `E2E_DRIVE_FOLDER`, `kladiia-e2e-backups` by default) the workflow points the copies at Google Drive. **Make a client of its own for the tests, never the one of production**: the scope `drive.file` only reaches what the client itself created, so production's copies, made by another client, are out of its sight. Once, on your machine:

1. In Google Cloud, a new project with the Google Drive API on, an OAuth client of type **Desktop app**, and the consent screen published ("In production", or the token lapses in 7 days).
2. `rclone config`: a new remote named `drive`, type Google Drive, that client id and secret, scope **`drive.file`**, authorise it in the browser.
3. Save the content of the `rclone.conf` that rclone wrote as the secret `E2E_DRIVE_RCLONE_CONF`.

`scripts/env.mjs` refuses to start, before anything is written, when the folder is not named `kladiia-e2e…`, when the scope is anything but `drive.file`, or when the client sees any entry at the root of the Drive that is not `kladiia-e2e…`. After the run `env:drive-clean` deletes that folder. To try it locally put the file in `env/.drive/rclone.conf` and `E2E_BACKUP_TARGET=drive:kladiia-e2e-backups` in `.env`.

## Payments

The environment charges through a stand-in of Paddle (`env/paddle/proxy.mjs`; `src/data/purchases.ts` buys with it). `tests/payments.global.ts` starts the backend against the **sandbox of Paddle**: real payment windows with test cards, real subscriptions, charges, refusals and renewals (`src/data/paddle.ts`). A proxy (`env/paddle/proxy.mjs`) is between the backend and Paddle only to break a call on purpose.

- Credentials: `E2E_PADDLE_API_KEY` and `E2E_PADDLE_CLIENT_TOKEN` of a sandbox account (on a developer's machine they are read from `../kladiia-backend/.env`). Without them the file is skipped; a live key is never accepted. The API key needs, on top of what the backend needs, **Notification settings (read, write)** and Adjustments (write). The default payment link of the sandbox must be set.
- Notices: each run opens a tunnel (`cloudflared`, which only reaches the door of the notices) and creates its destination in the sandbox, removing it at the end. `E2E_PADDLE_NOTICES=bridge` sends them from the test instead, for a key that cannot create destinations: the delivery of Paddle is then not tested.
- `E2E_RENEWALS=1` also runs what waits for a real renewal and a refund made in Paddle (about 40 minutes; the refund needs Adjustments: write and is skipped without it): `npx playwright test payments.global.ts --project=global --no-deps -g @renewal`.
- The subscriptions a test makes are cancelled when it ends.
