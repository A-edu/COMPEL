# AGENTS.md — COMPEL

Standing rules for any coding agent working in this repository. They apply in every sprint. Read this whole file before starting a task.

## What COMPEL is

COMPEL verifies data-sharing requests between Saudi government entities against the Personal Data Protection Law (PDPL). A **requesting entity** submits a data-sharing request to a **providing entity**; the providing entity responds with its Record of Processing Activities (RoPA) entry and a position on the request. Later sprints add AI agents that extract fields from the documents and check them against PDPL.

This is a graduation project (KSU, Software Engineering). The app is a realistic demo, not a production system: it must never contact real people or real government addresses.

**The published Replit app is the official demo** and is submitted with the repository link at the end of each sprint. Every environment, including the published one, holds demo data only. "Production" in this repository means the published Replit deployment, not a real government system.

## Specs: what to build

- What to build lives in one spec per sprint: `specs/sprint-<n>.md`. **The current sprint is `specs/sprint-3.md`.**
- User story definitions (US-xx) live in `docs/backlog.md`. Read a story's definition before building it. If it disagrees with the spec, stop and ask.
- Tasks reference spec sections by number (e.g. "implement §6.1"). Read the referenced section, plus §2 (decisions), §3 (data model) and §4 (API contract) of the same spec, before writing code.
- The spec's **Progress** checklist shows what exists. Tick items in the same commit that completes them.
- If the spec and this file disagree, this file wins for rules; the spec wins for features. If a task contradicts the spec, stop and ask.
- Never renumber spec sections. Other documents reference them.

## Terminology

Use these terms exactly, in code and UI.

- **Entity**: a government body, with a name, a short slug and a data office email.
- **DPO**: a user who acts for one entity. Belongs to exactly one entity.
- **Compliance officer**: a user holding the compliance officer role, who reviews requests in the review console. Belongs to SDAIA but acts as a reviewer, not for SDAIA.
- **Data-sharing request** ("request"): has a requesting entity and a providing entity. Whether an entity is the requester or the provider is decided **per request**; the same entity sends some requests and receives others. Users have no requester/provider role.
- **Reference**: the request's unique, human-readable ID.
- **RoPA entry**: the providing entity's Record of Processing Activities document for a request.
- **Position**: the providing entity's endorsement of, or objection to, a request.
- **Flag reason**: why a request needs an officer's decision. A request with at least one is flagged.
- **Decision**: the final outcome of a request. Either an officer's approval or rejection of a flagged request, with a written justification, or a system decision: an approval only, recorded under the outcome rule, with the check report in place of a justification.
- **Pipeline run**: one automated review of a request, started by the provider's response or by a correction.
- **Extraction**: the stored reading of one document: for each rule-set field, the value found with the exact text it came from, or not found, or ambiguous.
- **Finding**: the result of one check on one request, citing the PDPL clause and the rule-set version it used.
- **Rule set**: the single, versioned list of fields, checks, what passing means and the clause each check cites (`docs/rule-set.md`).
- **Check report**: the readable list of every check, its result and its clause, in a full view and a reduced view for the requester.
- **Correction**: a new RoPA entry the provider submits on a flagged, undecided request; the original is kept and the affected checks run again.

## Access rules (enforce on every query)

1. A DPO can see a request only if their entity is its requesting or providing entity. Otherwise respond **404 Not Found**, never 403, so the request's existence is not revealed.
2. Only the providing entity's DPO can respond to a request (RoPA entry and position), or correct its RoPA entry while the request is flagged and undecided. A party to the request who is not the provider gets 403.
3. The requesting entity sees a request's status, but **not** the provider's RoPA document, its corrections, the position, the flag reasons, the extracted fields or findings that involve the RoPA, the purpose comparison or the summary of why a request was not auto-cleared: not on a screen, in a download, in an API response or in an email.
   - While the run started by the provider's response is in progress it sees "Under automated review". A request the pipeline did not auto-clear shows it "Under review" until a decision is recorded, including while a correction runs again, so it can't tell why or that a correction was made. A request the provider responded to before Sprint 3 keeps the label it had ("Responded").
   - Once a decision is recorded it sees the outcome and, if the request had a pipeline run, the reduced check report (current spec §3.6), but never a justification.
4. A DPO cannot create a request whose providing entity is their own entity.
5. All request queries go through one scoping helper in the API. For a DPO it filters by the current user's `entityId`; for a compliance officer it limits results to pending, under automated review, flagged and decided requests. Never query requests directly from a controller, and never trust an entity ID or role sent by the client for authorization.
6. Only compliance officers can reach the review console. Only compliance officers record decisions on flagged requests, and only they can reject. An officer can open a request under automated review but cannot decide it. An officer has no DPO access, even to their own entity's requests.
7. The system records only approvals, and only under the outcome rule: every check passed and the provider endorsed the request. Nothing a client sends can make the system record a decision.

## Architecture

- **Monorepo** with npm workspaces:
  - `apps/api`: NestJS (default Express adapter), TypeScript, Prisma, PostgreSQL.
  - `apps/web`: Next.js (App Router), TypeScript, Tailwind CSS, shadcn/ui.
- **One origin.** Next.js rewrites `/api/*` to the NestJS server. The browser only talks to the Next.js origin, so the session cookie is first-party. Do not set up CORS for cookies; use the rewrite.
- **Database:** PostgreSQL via `DATABASE_URL` only. Prisma is the only way the API touches the database. Replit gives the workspace a development database and the published app a separate production database; both are reached through `DATABASE_URL`. Schema changes reach production only through Prisma migrations (`prisma migrate deploy`), never by hand.
- **File storage:** behind a `StorageService` interface with two drivers, chosen by `STORAGE_DRIVER`:
  - `replit`: Replit App Storage. Used in the workspace and the published app, because a deployment's filesystem does not persist across redeploys. The workspace and published app share one bucket and, for now, one prefix: every key starts with `STORAGE_PREFIX`, set to `demo` in both. Real uploaded documents get generated, unique keys, so the two environments never collide there; seed data is the deliberate exception — it uses fixed keys (e.g. `seed/<slug>-<slug>/request-form.pdf`) so the workspace and published app share one copy instead of each uploading a redundant one. **Never delete files in bulk or by prefix**, since that would remove the published app's documents too.
  - `local`: writes to `UPLOAD_DIR` (gitignored). Used by tests only.
  - Store files under generated keys, never the user's filename. Accept PDF and DOCX only, checked by content type and extension, up to `MAX_UPLOAD_MB`.
- **API modules:** `auth`, `entities`, `requests`, `documents`, `mail`, `storage`, `prisma`. Controllers stay thin; logic lives in services. Validate every request body with DTOs.
- **NestJS runs as ESM.** `@nestjs/core`, `@nestjs/common`, `@nestjs/platform-express`, `@nestjs/testing` and `@nestjs/config` ship ESM-only from Nest 12 onward, so `apps/api/package.json` sets `"type": "module"`: relative imports use explicit `.js` extensions, `main.ts` uses a top-level `await bootstrap()`, and tests run on Vitest rather than Jest because of this (see Testing). If a *different* dependency turns out to be CommonJS-only and breaks under ESM, stop and report it instead of rewriting the build setup.

## Authentication invariants

Email OTP with server-side sessions. Endpoints and screens are in the sprint spec; these rules never change:

- No passwords, no JWTs, no sign-up. Accounts exist only through the seed script.
- OTP codes: 6 digits from `crypto.randomInt`; stored only as an HMAC-SHA256 hash keyed by `OTP_HASH_SECRET`; single-use; expire after `OTP_TTL_MINUTES`; locked after `OTP_MAX_ATTEMPTS` wrong attempts; compared in constant time.
- Responses never reveal whether an account exists or which part of a login failed.
- Sessions: random 32-byte token, stored only as a SHA-256 hash, sent as cookie `compel_session` (`httpOnly`, `Secure` except on localhost, `SameSite=Lax`, `Path=/`). Rejected after `SESSION_IDLE_MINUTES` idle or `SESSION_ABSOLUTE_HOURS` total. Logout deletes the session server-side.
- The session guard attaches `{ userId, entityId }` to each request. This shape is a contract; do not change it.
- Rate-limit code requests with `@nestjs/throttler`.
- Record login successes, failures, logouts and expiries in `AuthEvent`.
- Never store or log codes or tokens in plain text, except the dev-only console fallback under Email.
- **Never add a fixed code, master code or login bypass**, in any environment, including for tests.
- The Next.js `proxy.ts` (called middleware before Next.js 16) only redirects to `/login` when no session cookie exists. It is a convenience, not security; the API decides who is logged in.

## Email

- Send through Nodemailer over SMTP. **No email service provider (Resend, SendGrid, Mailgun, Postmark, SES, etc.)**: no sending service built for apps, and no email API or SDK. Signing in to an ordinary mailbox over SMTP is not an ESP.
- The workspace and the published app both send through the **team mailbox**: one mailbox on the team's own domain, hosted on Namecheap Private Email. The team shares its credentials; set its `SMTP_*` values in the workspace Secrets and in the deployment's Secrets.
- The team domain and its addresses live **only in Secrets**, never in the repository. The mailbox is `team@<team domain>`; `otp@` and `no-reply@` are aliases of it.
- **Safety switch:** whenever `MAIL_REDIRECT_TO` is set, in any environment, every outgoing email goes to that address regardless of recipient. It **must be set** in the workspace and the published app, to `otp@<team domain>`, so every login code lands in the team mailbox.
- `MAIL_FROM` uses an address on the team domain (`no-reply@`, or `team@` if the mailbox refuses to send from the alias). A `.example` sender fails SPF and DMARC on real mail.
- Anyone who can read the team mailbox can log in as every DPO. Share its credentials only with the team.
- Before the team domain lapses, point `MAIL_REDIRECT_TO` and the `SMTP_*` values elsewhere in both environments, so a later owner of the domain never receives login codes.
- If SMTP is not configured, log the OTP to the API console in development only, and refuse to start when `NODE_ENV=production`.
- All seeded addresses use the reserved `.example` domain. **Never** put a real email address (especially `.gov.sa`) in code, seed data, fixtures or tests.

## Seed data rules

- The seed script must **refuse to run unless `DEMO_MODE=true`**. It runs in the workspace and on every start of the published app, so it must be idempotent: running it again never duplicates or deletes data.
- Real Saudi government entity names are allowed; their addresses must be on `.example`. Flag any official name you are unsure of rather than guessing.
- Seeded documents are placeholder files clearly marked **"SYNTHETIC — DEMO DATA"**.
- Seed contents for the current sprint are defined in its spec.

## Design system

- **Identity:** black and white, simple and straight. Dark login screen; light inner screens.
- **Fonts:** Geist (UI) and Geist Mono via `next/font`. Geist Mono for request references, OTP digits and email addresses. Tabular figures in tables and dates. Weights: regular, medium, semibold only.
- **Colour exception:** red, amber and green only for status and errors, used small and only where they carry meaning.
- **Components:** shadcn/ui first. Do not hand-build what shadcn provides.
- **Motion:** animated backgrounds only on the login screen. Respect `prefers-reduced-motion` everywhere.
- **Minimal inner screens:** every screen after login shows only what the user needs to act. No dates, counts, IDs or metadata unless the spec lists them. When in doubt, leave it out. The requests list's **Updated** date (`docs/design/sprint-2.md`) is a listed exception.

**Inner screens** (every page inside `app/(app)/`). Build pages from the shared pieces in `components/app/`; don't restyle them per page.
- **Canvas and surfaces:** the page is a warm off-white canvas; content sits on surfaces (shadcn `Card` with the `surface` preset): a hairline ring, a 1 px contact shadow and a 12 px radius. Neutrals are tinted, never pure `#fff` or `#000`. One surface per job: sections inside a surface are divided by hairlines and headings, never by cards inside cards.
- **Width:** one container, `max-w-5xl` with `px-4 sm:px-6`, shared by the header and every page so their left and right edges line up.
- **Page header:** `PageHeader` with a title (28/34 semibold, tight tracking), an optional line beneath (a `Reference` or a muted sentence) and an optional actions slot on the right.
- **Primary action:** black button, white text (`Button` default). Secondary: `outline`. Tertiary or cancel: `ghost`. One primary action per screen.
- **Lists:** rows inside one card, separated by hairlines, the whole row a link with hover fill and an inset focus ring, and a muted chevron on the right.
- **Forms:** one card in a centred column (`max-w-2xl mx-auto`, the page header inside it); fields stacked with 24 px gaps; a card footer separated by a hairline, with **Cancel** (ghost) then the primary button, right-aligned.
- **Status and errors:** `StatusBadge` only for status: a neutral badge with a line glyph (`docs/design/sprint-2.md` → Status vocabulary); red only for validation and error text.
- **States:** loading uses `Skeleton` shaped like the content it replaces. Empty and error states are text-led (a short heading, a sentence, an optional action), left-aligned inside the surface, with no icon tile.
- **Motion:** at most a 150 ms fade on page content and standard hover and focus transitions; nothing under `prefers-reduced-motion`.
- **Sprint 2 screens** follow `docs/design/sprint-2.md`. Where it differs from this section, it wins.

## Environment variables

Keep `.env.example` complete and in sync. Never commit `.env`.

```
NODE_ENV=development
DEMO_MODE=true
DATABASE_URL=
TEST_DATABASE_URL=
OTP_HASH_SECRET=
OTP_TTL_MINUTES=5
OTP_MAX_ATTEMPTS=5
OTP_RATE_WINDOW_SECONDS=600
OTP_RATE_LIMIT_PER_EMAIL=5
OTP_RATE_LIMIT_PER_IP=30
SESSION_IDLE_MINUTES=15
SESSION_ABSOLUTE_HOURS=8
SMTP_HOST=mail.privateemail.com
SMTP_PORT=587
SMTP_USER=
SMTP_PASS=
MAIL_FROM="COMPEL <no-reply@compel.example>"
MAIL_REDIRECT_TO=
STORAGE_DRIVER=replit
STORAGE_PREFIX=demo
UPLOAD_DIR=./uploads
MAX_UPLOAD_MB=10
API_PORT=3001
ANTHROPIC_API_KEY (secret): Anthropic API key for the pipeline. Set separately in the workspace and the published app. Never commit it.
PIPELINE_MODEL: default model for every pipeline step; claude-haiku-5-5 when unset.
PIPELINE_MODEL_EXTRACT: model for field extraction; PIPELINE_MODEL when unset.
PIPELINE_MODEL_FIELD_CHECK: model for field-level checks; PIPELINE_MODEL when unset.
PIPELINE_MODEL_CONSISTENCY: model for cross-document checks; PIPELINE_MODEL when unset.
PIPELINE_MODEL_PURPOSE: model for purpose compatibility; PIPELINE_MODEL when unset.
PIPELINE_INTERNAL_TOKEN (secret): long random token the app sends to its own internal endpoint to run each pipeline step. Required in the published app; without it every run ends flagged. Set separately in the workspace and the published app. Never commit it.
PIPELINE_SELF_URL: base URL the app calls for each pipeline step. In production it defaults to the first REPLIT_DOMAINS entry; in the workspace, setting it sends steps through that URL instead of running them in-process.
PIPELINE_PROBE_SECONDS: verification only. When set, each new run ends with a probe step that makes one tiny model call and keeps the run going this many seconds. Leave unset.
```

## Commands

All scripts below exist and are functional as of §5.4. `db:seed` requires a built `apps/api/dist` (it runs the compiled `dist/seed/seed.js`, not the `.ts` source directly — NestJS's decorator syntax isn't supported by Node's native TypeScript stripping) and refuses to run unless `DEMO_MODE=true`.

- `npm run dev`: start API and web together, in development mode
- `npm run build`: build both apps
- `npm start`: start the built API and web together (used by the published app)
- `npm run lint`
- `npm test`: unit and API e2e tests
- `npm run db:migrate`: `prisma migrate dev` (workspace only)
- `npm run db:deploy`: `prisma migrate deploy` (published app)
- `npm run db:seed`
- `npm run db:reset`: destructive, workspace only, see working rules
- `npm run eval`: builds the API, then runs every case in `apps/api/eval/dataset` through the pipeline steps and the real model, and writes a report to `apps/api/eval/reports/` (gitignored). Needs `ANTHROPIC_API_KEY` and costs money, so it is not part of `npm test`. `EVAL_DATASET=docs/demo/sprint-3 npm run eval` scores the demo documents instead (a folder in the same format, relative to the repository root).

## Testing

- API: Vitest (Nest default, since Nest 12's core packages are ESM-only — see Architecture) for services; Supertest e2e for endpoints against a separate test database.
- Each spec section lists the tests that define "done" for it. A section is not done until they pass.
- E2e tests use `TEST_DATABASE_URL` (a separate Postgres schema in the development database) and the `local` storage driver. They must refuse to run if `TEST_DATABASE_URL` equals `DATABASE_URL`, and never touch the production database or App Storage.
- Tests read OTP codes from a mocked mail transport.
- Do not run Playwright or other browser automation inside Replit.

## Working rules for agents

- Work on a feature branch, never directly on `main`. Keep commits focused.
- **Ask before:** installing or upgrading any dependency, running `db:reset` or any migration that drops data, pushing to a remote, changing the deployment configuration, or changing auth or access-rule behaviour.
- Migrations must be additive where possible. A migration that drops or renames a column or table will run against the published app's data on its next start; flag it explicitly.
- **Run without asking:** lint, tests, build, type checks, `db:migrate` for additive changes.
- Schema changes go in their own commit and must be mentioned explicitly in your summary.
- Never weaken or delete a test to make it pass. If a test seems wrong, say so and explain why.
- Never invent requirements. If something is unspecified and matters, stop and ask.
- End every task with a short summary: what changed, how to try it, what is left, and any assumptions.
