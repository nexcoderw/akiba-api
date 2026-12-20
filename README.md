# Akiba API

NestJS 11 / TypeScript ESM API. `@nexcoderw/akiba-db` owns the Prisma schema, migrations and connection
lifecycle. Build the sibling `api/db` package before installing or building this repository.

## Environment

Use only the existing development and production Neon branches, their default database and managed
owner. Development loads `.env.local`; an explicitly selected `NODE_ENV=production` loads optional
`.env.production`, with injected secrets taking precedence. Copy the corresponding `.example` file
and fill secrets privately. The examples use `sslmode=verify-full` for explicit certificate and
hostname verification. The API needs only the pooled `DATABASE_URL`; direct migration connections
and guarded live database checks remain in `api/db`. No separate database or role is provisioned here.

Offline unit, module and HTTP tests replace the database module with fakes. `NODE_ENV=test` loads no
environment file, keeps no database URL and cannot initialize a real database pool. It describes the
test process, not another database environment.

The operator-only first-owner command stays disabled by default. Initialization requires an explicit
`NODE_ENV` and matching command target, interactive host/database/user and email confirmation, a
live database identity check, and a transaction lock. It reserves one pending global identity and
platform staff record with the protected owner role, with no password, verified email, MFA factor,
or session. A pending or disabled staff record still blocks another initialization. Never run this
command against a live branch without an approved owner and reviewed recovery plan: reservation is
one-time. Complete the protected email/password/authenticator flow below. Compare the displayed host against the separately
approved Neon branch registry before confirming; the SQL check verifies the connected database and
role, but it cannot independently prove Neon branch ownership.

The old activation path trusted an operator-typed mailbox assertion. It is now closed. The
`bootstrap:platform-owner:activate` command remains disabled with `BOOTSTRAP_ENROLLMENT_UNAVAILABLE`;
use the mailbox-proof flow below instead of operator assertions. Do not mark the pending
identity active or set `email_verified_at` manually. Future loss of owner access requires a
separately authorized governance/recovery procedure; it must not reopen initialization. The
database-managed owner connection and absent RLS policies remain a separate production isolation
blocker. Invitation delivery retains its separate release approvals and stays disabled by default.
Any pending owner reserved by the older command may already have a password and an unverified TOTP
factor; leave it pending for a separately reviewed enrollment repair. Any owner previously
activated through the old mailbox assertion needs a separate security review; this change does
not retroactively prove mailbox ownership or revoke an existing session.

### First-owner enrollment

This implementation is a draft until human checks, reviewed migration deployment, real development
email delivery and browser verification pass. It does not repair an already active owner. Database
cleanup is separate; no reset, deletion, bootstrap bypass or automatic migration is added.

Review/apply the additive draft migration `20261119080000_platform_owner_enrollment` through the
canonical DB repository's guarded development workflow. Generate/build that package before API
checks, and pin its reviewed source commit in `akiba-db-revision.txt` for CI and deployment. The SQL
is authored, not generated from a live diff; review status/drift and SQL before applying it.

Set `PLATFORM_OWNER_BOOTSTRAP_ENABLED=true` only for an operator-authorized setup window. Configure
independent token/TOTP keys, the current dummy Argon2id hash, exact admin Origin and a verified Resend
sender/API key. Bootstrap reads explicitly configured Resend credentials independently of the email-OTP
and MFA-management flags; neither flag needs enabling for enrollment. Keep keys stable after setup.
The operator must verify sender/domain ownership; a configured address alone is not proof.

From `api/api`, after building and approving the selected development target:

```sh
NODE_ENV=development npm run bootstrap:platform-owner:init -- development
NODE_ENV=development npm run bootstrap:platform-owner:send-enrollment -- development
```

Each command requires an interactive terminal and exact target confirmation. The second sends only
to the sole pending system owner's stored email, never a caller-supplied recipient. It allows at most
three explicit sends, at least 60 seconds apart; a new send invalidates all prior setup state. A failed
or uncertain provider submission is not automatically retried and cannot be exchanged until the API
records provider acceptance. Acceptance does not prove delivery. After the cap, stop for operator
review; do not manually clear counters or revive legacy activation.

The email contains the fixed `/enroll/platform-owner` page link and a separate one-use 256-bit code,
never a proof in a URL. On the admin screen, exchange the code, create a password of at least eight
characters under the canonical NFC/blocklist/Argon2id policy, explicitly generate the authenticator key,
and confirm its current six-digit TOTP. Setup expires 15 minutes after email issuance, permits at most
three key generations and five total TOTP failures. New keys supersede earlier versions without
resetting the attempt counter. Cancellation/expiry requires a new operator-issued email.

Six fixed POST endpoints under `/api/v1/platform/bootstrap/enrollment` are `exchange`, `status`,
`password`, `setup`, `complete` and `cancel`. All enforce exact admin Origin and bounded throttling;
all except exchange require an origin-sealed HttpOnly challenge cookie plus CSRF. These proofs are
stored separately from login challenges and cannot authorize platform routes. Responses are no-store.
Exchange/status/password return `{ stage, expiresAt }`; setup returns `{ secret, version }`; completion
returns `{ recoveryCodes }` once and clears all platform cookies; cancellation returns 204 and clears
cookies. Swagger source defines validation and failure contracts.

Completion atomically creates credentials, verifies the bound mailbox, activates the sole pending
system owner, records identity/MFA audits, and issues ten hashed recovery codes using the DB-triggered
current generation. No admin session is issued. Save the codes, return to normal login, and wait for
a new authenticator code: the setup time step has already been consumed. If completion times out,
try normal sign-in rather than replaying activation. Lost recovery disclosure cannot be retrieved.
Disable the bootstrap flag after successful setup. Never use this path to reset an active owner.

The offline service and HTTP regression suites cover proof lifecycle, restrictions, actual TOTP,
attempt bounds, Origin/CSRF, DTO rejection and cookie handling. They have not been executed by the
agent and do not establish live constraints, serializable races, email delivery or production readiness.
Historical release-gate assessments later in this README predate this draft and remain unverified.

## Human verification

```bash
npm run format
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

Run `npm run start:dev` only after configuring the development environment and checking its migration
status in `akiba-db`. Before listening, the API checks for the catalog, business audit, stock, and
expiry tables through its configured database pool. If startup logs `startup.inventory_schema_missing`,
verify the API's pooled endpoint matches the environment selected in `akiba-db`, then review and deploy
the pending migrations through that repository. The startup check only inspects relation presence.
Apply migrations separately and use `migration:check` to review schema drift. Agents edit and inspect
files; humans execute checks and Git writes.

## Render build and runtime

Use Node `>=22.12.0 <23`. `.node-version` selects major 22 locally and in CI. In Render,
set **NODE_VERSION=22** explicitly: an existing dashboard value takes precedence over version files.
Remove any old Node 26 override. The local terminal must also switch to Node 22 before verification.
See [Render Node version selection](https://render.com/docs/node-version).

The failed command `npm install --include=dev && npx prisma generate && npm run build` invokes
Prisma in the wrong repository. This API has no Prisma schema or direct CLI dependency. A missing
local command permits [npx to fetch a package](https://docs.npmjs.com/cli/v11/commands/npm-exec/),
which explains the reported incompatible Prisma 8 command. The inspected canonical DB dependency
uses matching Prisma CLI/Client **7.10.0**. Keep generation in that repository; do not install Prisma
8 or use `prisma contract emit` here. No API package lifecycle script runs Prisma generation.

The supported integration remains `file:../db`. The local DB package declares `dist` in its package
files, including its compiled generated client, but registry artifact availability/authorization was
not verified. Do not replace the dependency with an assumed published version. A prepared sibling
allows the ordinary API build `npm ci --include=dev && npm run build`; a standalone Render checkout
needs the sibling prepared first. [Render retains only the service root](https://render.com/docs/monorepo-support),
so the deployment helper stages both packages inside `.render`, preserving their sibling paths.

Configure a native Node Render service using the API repository with its Root Directory blank:

| Setting                  | Value                                                                  |
| ------------------------ | ---------------------------------------------------------------------- |
| Build Command            | `node scripts/render-build.mjs`                                        |
| Start Command            | `npm --prefix .render/api run start:prod`                              |
| NODE_VERSION             | `22`                                                                   |
| NODE_ENV                 | `production`                                                           |
| HOST                     | `0.0.0.0`                                                              |
| PORT                     | Render-provided port; do not hardcode it                               |
| DB_REPOSITORY_READ_TOKEN | Protected GitHub credential with read-only contents access to akiba-db |

Set the Build Command above. Render and GitHub Actions read the same reviewed DB commit from
`akiba-db-revision.txt` in the API checkout. Keep `DB_REPOSITORY_READ_TOKEN` as a build secret with
read-only access to `akiba-db`. Remove the legacy `AKIBA_DB_SOURCE_REVISION` settings from GitHub
Actions and Render after both are building from an API commit that includes the revision file.
The helper passes it only to Git through temporary process configuration, suppresses Git diagnostics,
and does not persist it in the fetched repository. Dependency subprocesses receive a small environment
allowlist without application credentials, inherited Node hooks or npm credential configuration.

The helper installs locked dependencies with `npm ci`, checks matching stable Prisma 7 versions,
generates/builds the canonical DB source without a connection URL, builds the API, installs only
runtime dependencies in the final sibling packages and checks public database exports without
constructing a client. Because Node resolves a linked sibling from its real directory, the helper
links each declared DB peer dependency to the API runtime installation after the final API install.
This shares NestJS, reflect-metadata and RxJS instances without retaining development dependencies.
Missing API runtime peers fail the build; no package manifests or lockfiles are rewritten. It copies no `.env` files and executes no migrations or server. Existing
`.render` output is replaced only if it has this helper's ownership marker; an unrecognized directory
fails closed. Build failure prevents a successful artifact. Runtime starts the compiled `dist/main.js`
through the existing `start:prod` script, from `.render/api`.

Supply production application configuration through Render, following `.env.production.example`:
`DATABASE_URL`, `API_PUBLIC_ORIGIN`, `CORS_ORIGINS`, `PLATFORM_ADMIN_ORIGIN`,
`PLATFORM_AUTH_TOKEN_PEPPER`, `PLATFORM_AUTH_DUMMY_PASSWORD_HASH`, `PLATFORM_TOTP_KEYRING`,
`PLATFORM_TOTP_ACTIVE_KEY_ID`, `OWNER_AUTH_TOKEN_PEPPER` and `OWNER_ENROLLMENT_TOKEN_PEPPER`.
Set `ORGANIZATION_PORTAL_BASE_DOMAIN` to the production tenant DNS base domain; production rejects
`ORGANIZATION_PORTAL_ORIGIN` (the fixed-origin development setting). List approved exact portal
origins in `CORS_ORIGINS`.
Use HTTPS origins and independent secret material. Set `PLATFORM_AUTH_COOKIE_SECURE=true`,
`OWNER_AUTH_COOKIE_SECURE=true`, `SWAGGER_ENABLED=false` and, while the current single-process
throttle is used, `PLATFORM_AUTH_SINGLE_INSTANCE=true` with exactly one service instance. This
acknowledgment is not distributed throttling or a production security sign-off. Configure trusted
proxy settings only for verified infrastructure. Leave bootstrap, delivery and MFA management release
flags disabled until their existing prerequisites have been approved. Feature-specific provider keys
and the password corpus (`PASSWORD_BLOCKLIST_FILE`, `PASSWORD_BLOCKLIST_SHA256`) must be provisioned
separately when those features are enabled; the artifact does not copy arbitrary operator files.

Dependency inspection found Nest 11.2.7, Nest CLI 11.0.24 and TypeScript 5.9.3. The lockfile audit
reported **3 high and 13 moderate** vulnerabilities. High findings include body-parser, multer and
the affected Nest Express adapter chain. Moderate findings include js-yaml/Swagger, qs, fast-uri,
glob/minimatch and TypeScript ESLint/CLI dependency chains. No security upgrades were applied without
regression evidence; the audit's Nest CLI 12 suggestion is a major upgrade, not an automatic repair.
Do not run `npm audit fix --force`. These advisories remain unresolved deployment risks requiring a
separate compatible dependency update and full regression checks.

Human verification after selecting Node 22 and preparing the reviewed sibling DB package:

```bash
node --version
npm ci --include=dev
npm ls prisma @prisma/client @nexcoderw/akiba-db
npm run format
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
node --input-type=module -e "const db = await import('@nexcoderw/akiba-db'); if (![db.DatabaseModule, db.PrismaService, db.PrismaClient].every(value => typeof value === 'function')) process.exit(1);"
npm audit
```

The build helper itself requires an operator-run build with the protected source token and reviewed
revision to verify the complete staged artifact. Never paste those credentials into command output.
Code inspection and read-only dependency audits are not a successful Render build. The production
NO-GO gates later in this README remain in effect, including independent tenant isolation, migration
verification and operational readiness. No production deployment or database operation is authorized
by this build repair.

## HTTP contract

Routes use `/api/v1`. `/api/v1/health/live` reports process liveness, not database readiness.
Development OpenAPI is available at `/docs`; production Swagger stays disabled. OpenAPI definitions
remain executable source under `src/docs/`. No separate documentation/report directory is maintained.

Failures use `application/problem+json` with approved `type`, `title`, `status`, `detail`, `code`,
server-generated `requestId` and optional bounded field `errors`. Match stable codes in clients and
render approved messages as text; do not display raw backend objects. Request IDs also appear in
`X-Request-Id`. Logs exclude bodies, query strings, credentials and raw exception messages/stacks.

Platform and organization sessions retain separate host-only cookies, origin/CSRF checks and live
permission/membership validation. Exact credentialed CORS is not authorization. Managed-owner
privileges and the current absence of RLS do not establish production tenant isolation; complete
organization permission/branch policies, shared abuse controls and security auditing still need work.

## Tenant security

Every HTTP route declares an access boundary. Unclassified routes and protected declarations missing
the required real guards are denied. Public credential handlers still retain their origin/CSRF,
validation and abuse controls. Platform permissions never authorize organization access.
Platform business services require the exact server-issued principal and recheck live session, account,
MFA and declared permissions before reading or mutating records. Audit actors must match that principal;
internal callers cannot authorize themselves by supplying an actor UUID or copied identity.

Set API_PUBLIC_ORIGIN to the actual shared API origin, and list each approved portal in CORS_ORIGINS.
Organization requests validate both the request authority and approved portal Origin; neither grants
membership. Forwarded hosts are used only from explicitly trusted proxy addresses and must be a single
approved authority. Unknown, reserved, nested or mismatched domains fail closed. Verified custom domains
need a future registry and are not supported. For local tenant routing, replace the fixed
ORGANIZATION_PORTAL_ORIGIN with ORGANIZATION_PORTAL_BASE_DOMAIN=akiba.localhost and list exact local
portal origins such as http://musomesa.akiba.localhost:4001. Production rejects local base domains.
A shared localhost frontend without a tenant label cannot silently select an organization by route ID.

Owner browser credentials are authenticated for one portal Origin. Old unsigned cookies require a new
sign-in; changing the Origin cannot replay them at a sibling portal, including for multi-organization
users. Cookies remain host-only on the shared API, with no parent-domain cookie. The current single
cookie name means signing into another portal replaces the active browser credential; simultaneous
portal sessions need a separately reviewed cookie/BFF design.

TenantAuthorizationService issues immutable, per-request contexts from live session membership,
ignoring tenant headers, body fields and client role claims. TenantPortalService accepts only issued
contexts, scopes the existing identity read by organization/membership/user, and rechecks active state,
password/session revocation and the system owner role inside a tenant transaction. PENDING organizations
now receive the same safe denial as other unavailable organizations. The existing owner dashboard
continues to use its explicit TenantIdentityRead capability. Future permissioned handlers declare a
typed RequireOrganizationPermission capability; undeclared tenant handlers still default deny.
Resource condition builders always retain the trusted organization.

Persistence ownership remains distinct: User/PasswordCredential are user-global security
records; OwnerSession is bound to one organization membership or a verified enrollment proof;
PlatformStaff, platform roles/permissions, MFA/sessions and authorization audits are platform
security records; Organization is the platform-managed tenant root; memberships, organization roles,
invitations, deliveries, enrollment and organization/ownership/acceptance audits are scoped associations.
Composite keys protect cross-organization assignments and role-permission mappings. The organization
permission catalog is version controlled in `akiba-db`; no tenant-defined capability strings are
accepted. Multiple active custom roles contribute a positive union of declared grants for the selected
organization only. Inactive roles, unknown permissions, and system-role lookalikes grant nothing.
The trusted system owner role receives the organization catalog, while owner-only capabilities cannot
be delegated through custom-role mappings. The owner-only capability is withheld unless the live
session has AAL2 with an MFA verification timestamp; no current management workflow invokes it.
Platform grants never enter this union.

OrganizationAuthorizationService rechecks live session, global account, credential, organization and
membership state and loads current role mappings. There is no permission cache, so committed role or
membership changes take effect on the next check. Resource scopes are explicit: organization-wide
checks use the issued organization; branch checks deny until verified branch membership exists.
OrganizationAccessManagementService exposes internal-only custom-role creation, detail and permission changes,
role disablement, assignment and ordinary membership state changes. Each operation locks the tenant
root, checks current actor grants in the same transaction, constrains delegation to the actor's
effective permissions, uses authorization versions, and writes an append-only actor audit. Owner-role
assignment/removal and owner membership suspension/revocation are denied in this service. Owner
enrollment remains the only existing path for protected owner assignment. No member invitation,
owner transfer, owner MFA step-up, public role editor or branch policy is exposed yet. Error responses
use the existing safe problem catalog; internal database exceptions are not reflected in public text.
Transaction-local settings are not row filtering or authorization.

The DB transaction helper snapshots scope and rejects nested tenant transactions; reuse the callback
client within one operation. Existing guarded DB suites cover physical pool cleanup/rollback/concurrency
and composite constraints; API tests use offline adapters and do not prove those live properties.
No live role audit was executed. Database-enforced isolation remains BLOCKED under the current no-RLS,
managed-owner policy; BYPASSRLS is not constrained by FORCE RLS. A production alternative requires a
separately approved least-privilege runtime identity and reviewed policies, not automatically created
roles. In api/db, the human may run npm run security:tenant:audit for read-only development evidence.
The API checkout must contain the reviewed full DB commit hash in `akiba-db-revision.txt`. CI and
Render validate the file before fetching `akiba-db`.

## Organization invitation email worker

Requesting delivery in Platform Admin queues the invitation. Run the standalone worker alongside
the API to submit eligible queued invitations to Resend. On the API release with its reviewed DB
package built, run these commands from the API checkout:

```sh
npm run worker:owner-invitations:production -- --check
npm run worker:owner-invitations:production
```

Both commands explicitly select `.env.production`. `--check` requires the reviewed delivery flags
and configuration, validates the database safeguards and prints counts by status and expired queued
proofs. It exits without claiming deliveries or contacting Resend. The second command requires a
stable `OWNER_INVITATION_WORKER_ID` and runs continuously. Start it under the deployment's service
supervisor after approving delivery. Use the same sender, keyring, token signing key, portal domain,
and acceptance path as the API that queued the invitation. For development use
`NODE_ENV=development npm run worker:owner-invitations -- --check` against the development database.

Verify that the recipient's HTTPS portal exists and that invitees can finish activation before
processing a real production queue. Queue items retain the original sender, destination and proof
expiry. Changing the environment does not rewrite existing items. An item queued with a localhost
destination or an expired proof needs review before a new invitation is issued. Reconcile uncertain
submissions through Resend and the invitation audit before reissuing. A confirmed submission means
Resend accepted the email. Check Resend delivery events separately for mailbox delivery.

## Step 5 session foundation

Platform and organization sessions use separate opaque 32-byte random tokens and keyed SHA-256
digests. Cookies are HttpOnly, Secure in production, SameSite Strict, Path `/`, and host-only;
their CSRF companions are readable for the exact-origin double-submit header. Login and MFA
transitions issue fresh cookies and CSRF values. The server checks idle and absolute deadlines,
current account and credential state, and live platform permissions or the bound organization
membership on each protected request. Activity writes are coalesced. Token lookup uses a unique
digest index. Tokens, digests and cookies are never returned by session-listing methods.

An owner login creates a session for the single selected active owner membership. A user with
multiple owner memberships must sign in from a tenant-specific approved portal Origin. Enrollment
verification instead creates a short-lived provisional session bound to its verified challenge.
That session can only reach invitation acceptance. Password-only provisional sessions now receive
AUTH_MFA_REQUIRED and cannot activate owner membership. Acceptance requires an AAL2 enrollment
session plus persisted invitation-bound stepUpVerifiedAt evidence newer than five minutes and not
in the future. Successful acceptance consumes the challenge and clears the provisional cookie;
it does not issue an organization session.
The Step 5 migration revokes all prior unbound owner sessions, so existing browsers must also
sign in again. Apply the reviewed DB migration and regenerate/build `api/db` before running this API.

Internal owner session methods can list at most 20 safe session summaries, revoke a selected or
other session within the caller's own membership, and atomically replace a full session token.
Rotation preserves the original absolute deadline and authentication evidence; the old token is
revoked in the same transaction. Platform internal methods likewise list and revoke only the
presenting staff identity's sessions. Existing logout endpoints revoke server-side and clear their
respective authentication cookies. Credential replacement revokes both contexts; organization role and
membership changes revoke affected organization sessions in the same transaction as the change.
Unimplemented step-up and new public session-management endpoints remain denied.

The current central API hostname owns the browser cookies. Origin sealing stops a cookie from
being replayed from a different approved portal, but the browser still stores one host-only cookie
for the central API. Same-origin `/api/v1` routing on each tenant hostname is needed for browser
cookie isolation across simultaneous portals. Do not set a parent-domain privileged cookie.
The in-process throttle and account attempt stores are insufficient across multiple API replicas;
shared bounded abuse counters and a reviewed failure policy are required before production sign-in.
No database RLS policy exists and the Neon-managed owner is not an isolation boundary. Platform
primary authentication, MFA outcomes and logout now use the existing append-only identity audit
table. Organization sessions and internal remote session management still need atomic security
auditing before being treated as production complete.

## Global identity and credential foundation

User is global; OrganizationMembership and PlatformStaff remain separate assignments. Creating or
verifying an identity grants neither assignment. UserIdentityService and PasswordCredentialService
are internal services with no new HTTP routes. Every administrative operation requires an issued
platform principal and the live platform.identities.manage capability. Ordinary tenant contexts and
copied platform identities cannot invoke these operations. Profile selections exclude credentials.

Email identities use ASCII dot-atom local parts and NFC/IDNA domains converted to ASCII. Local parts
and domains are case-insensitive, with surrounding Unicode whitespace removed consistently. SMTPUTF8
local parts, quoted addresses, controls and ambiguous syntax are unsupported. Dots and plus-addressing
remain significant. PostgreSQL CITEXT uniqueness resolves concurrent duplicates; SQL rejects stored
Unicode/noncanonical syntax instead of silently rewriting existing identities. Display names are separate.

PENDING identities require mailbox proof before ACTIVE. Authorized review may suspend/reactivate an
eligible identity; DISABLED is terminal in this foundation. A shared account-state policy and live
credential checks apply to platform and owner login/session/MFA paths. Owner session creation rechecks
and locks account/credential eligibility after password work. Membership never overrides global state.
Platform MFA challenges retain the password proof's start time, so a concurrent password replacement
cannot be hidden by a later challenge insertion time.

Internal mailbox proofs expire after 15 minutes and store only purpose-separated token digests,
target email and identity version. Consumption is atomic and single-use. Identity changes invalidate
stale proofs. Email changes require proof for the new mailbox, revoke existing authentication state,
and retain the stable user ID. SQL clears stale verification and advances identity version on direct
email changes. Email delivery and public verification/account-management endpoints are not added.

New passwords generally require 15–1024 Unicode code points after NFC. First-owner enrollment accepts
eight or more because it requires authenticator verification before account activation. Both paths
allow at most 4096 submitted UTF-8 bytes.
Passphrases, spaces and Unicode are supported; passwords are never trimmed or truncated. Controls and
unpaired surrogates are rejected for creation. There are no composition rules or periodic expiry.
Legacy login inputs may be shorter: creation policy must not silently lock out existing credentials.
Existing rows retain normalization=raw; new hashes explicitly use nfc. Unknown/unsafe stored hash
formats are denied through dummy verification, not reset or deleted. Legacy data has not been inspected live.

The shared hashing service retains Argon2id v19, 65536 KiB memory, 3 passes, parallelism 1 and random
salts. Two expensive jobs per provider are allowed concurrently; excess work returns a safe 503.
Missing/invalid credentials use bounded dummy verification. Verified upgrades preserve stronger stored
costs and recorded normalization, use optimistic versions, and retain passwordChangedAt. Rehashing
does not apply new-password policy to a verified legacy secret; replacement explicitly applies NFC
and the current creation policy. Benchmark on the intended production
host; parameter strength and concurrency have not been certified by local measurements.

Before production password creation, configure PASSWORD_BLOCKLIST_FILE and PASSWORD_BLOCKLIST_SHA256.
The file contains one lowercase SHA-256 index per line of an entire NFC/lowercase common or compromised
password, not credential hashes. Use an independently reviewed, current corpus that includes long
compromised passphrases. Production requires at least 10000 unique entries, an expected file checksum,
and a file no larger than 16 MiB; size alone does not prove corpus quality. No submitted password is
sent over a network. Missing/corrupt data fails creation closed with PASSWORD_POLICY_UNAVAILABLE;
existing login verification does not load the corpus. Development/offline tests have a limited common
password set, not a production breach corpus. Restart after changing the configured dataset.

Credential setup/replacement requires trusted administrative or existing enrollment/bootstrap authority.
Passwords are hashed before opening a transaction. User/credential versions prevent lost updates;
password replacement advances its timestamp and revokes owner sessions, platform sessions, pending
MFA and enrollment/mailbox proofs in the same transaction. Suspension, disablement and compromise use
the same invalidation hook. Future MFA reset must invoke it as part of its reviewed workflow; no new
reset endpoint is implemented. Audit failure rolls back the associated changes. Existing enrollment
flows append real creation/verification events; bootstrap records pending identity creation only.
Rehash records an upgrade without revoking sessions or pretending the password changed.
Identity audit records contain action, actor IDs,
versions and request ID, never addresses, hashes, passwords or token material.

PASSWORD_POLICY_VIOLATION, PASSWORD_POLICY_UNAVAILABLE and ACCOUNT_ACTION_UNAVAILABLE use the existing
Problem Details catalog. Existing sign-in failures remain generic. Database roles/RLS remain the
production isolation blocker described above; these internal foundations do not authorize customer traffic.

Generate/build the updated sibling DB client before checking this API. Review and deploy the forward
identity_credential_foundation migration through the DB workflow before running changed authentication
paths. After reviewing the merged DB changes, update the pin in an API PR. From the API repository
root, with the sibling DB checkout at the reviewed commit:

```bash
git -C ../db rev-parse HEAD > akiba-db-revision.txt
```

API CI checks the candidate pin and builds the matching sibling package. Use the same pin when
staging a server release. Production migrations follow the separate reviewed DB workflow.

## Platform authentication

The separate first-owner enrollment flow above activates only an operator-reserved pending owner.
Ordinary authentication endpoints serve active, verified and enrolled platform staff; they cannot
activate a pending owner. Step 8 management preserves this separation.
No public platform registration or password reset is added.

Deploy the reviewed DB migration `20261111180000_platform_authentication_audit` before these API
changes. It expands CHECK constraints on the existing identity audit table without changing the
Prisma schema or public package types. Audit failure rolls back challenge creation, MFA consumption,
session issuance or logout rather than returning a success response. Unknown credential failures
use sanitized operational logs and purpose-separated account digests rather than creating identities.
Existing identity lifecycle history is retained.

| Endpoint                                | Browser contract                                                                                                                                                                   |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/platform/auth/login`      | Send email/password from the approved admin Origin. Receive `MFA_REQUIRED`, `VERIFY_MFA`, expiry, allowed methods and CSRF proof. The challenge is an HttpOnly cookie, never JSON. |
| `POST /api/v1/platform/auth/mfa/verify` | Send exactly one existing MFA method/proof and the CSRF header; the server resolves the account from the pending cookie. Never submit a challenge token or identity.               |
| `POST /api/v1/platform/auth/mfa/email`  | Existing opt-in fallback: pending cookie plus CSRF, no request body or recipient. Existing send cooldowns and quotas remain.                                                       |
| `GET /api/v1/platform/auth/me`          | Full session required. Returns safe identity, live roles/permissions, expiry and authenticated/MFA flags. `/session` remains an alias.                                             |
| `POST /api/v1/platform/auth/logout`     | Revoke the presented session and unused pending challenge, then expire session, challenge, step-up and CSRF cookies. Requires Origin and CSRF, including while MFA is pending.     |

Pending challenges expire within 60–300 seconds (default 300), allow at most the configured attempts
(default five), and contain only a keyed digest in PostgreSQL. The separate
`__Host-akiba-platform-challenge` cookie is signed for the configured administrative Origin,
HttpOnly, Secure in production, SameSite=Strict and host-only. Successful MFA consumes it atomically,
rejects reused TOTP steps, creates an independent opaque session token and rotates CSRF. Consumed,
expired and exhausted challenges cannot authenticate; terminal rejection clears the pending cookie.
Session and challenge tokens are never returned in JSON. Frontends must use credentialed requests
and keep only the returned CSRF proof, never authentication credentials, in JavaScript state.

Primary credentials, staff eligibility, identity version and declared platform permissions are
rechecked transactionally before issuing a challenge. Missing, suspended, disabled, unverified,
organization-only and unprivileged accounts receive the same generic credential failure. Existing
bounded Argon2id verification and malformed-hash dummy work are reused. Successful passwords also
consume account/network attempt quotas; there is no success-based counter reset. Capacity exhaustion
fails admission closed. Trusted client addresses use Express's explicit proxy allowlist.

MFA consumption, live eligibility reads, session issuance and audit persistence use a serializable
transaction. A serialization conflict returns a safe unavailable response rather than replaying an
uncertain operation. Session guards recheck account, credential, expiry and live roles on subsequent
requests. Logout uses conditional revocation, so only an actual change creates a revocation event.
Revocation that wins before MFA consumption prevents issuance. Logout cannot cancel a completion
that already committed or an operation already authorized; clients must serialize sign-in and logout.

Platform requests require the exact administrative Origin and an approved API/admin authority.
Forwarded authorities are used only from configured trusted proxy peers. Credentialed CORS remains
an explicit allowlist. A central API owns the host-only cookies: these guards enforce authentication
context, while physical browser cookie isolation on `admin.akiba.com` needs reviewed gateway routing.
No shared parent-domain cookie is used.

Errors retain `application/problem+json`, server request IDs and safe codes including
`PLATFORM_AUTHENTICATION_FAILED`, `PLATFORM_MFA_VERIFICATION_FAILED`,
`PLATFORM_SESSION_INVALID`, `ACCESS_DENIED`, `RATE_LIMITED` and `VALIDATION_FAILED`.
The catalog shares safe messages and statuses across related codes while preserving each accepted
code in the response. Login cannot reveal a missing MFA setup through a distinct public account-state
error.

Deployment remains restricted to a single API instance through
`PLATFORM_AUTH_SINGLE_INSTANCE=true`; a shared limiter and outage policy are required for replicas.
Persistent abuse counters across restarts, approved first-owner enrollment, live concurrency results,
and the managed-owner/RLS isolation design remain release prerequisites. Agent verification was
limited to source inspection and diffs; humans run npm and guarded development database checks.

## Platform MFA management and recovery

Step 8 reuses PlatformTotpCredential, PlatformMfaChallenge, PlatformRecoveryCode and the existing
opaque platform sessions. `PLATFORM_MFA_MANAGEMENT_ENABLED` defaults to false in both templates.
Keep it false until the forward database migration, generated package, keys, security sender and
notification worker have been reviewed and verified. Enabling it outside offline tests requires
explicit platform token and TOTP keys; TOTP keys cannot reuse any authentication pepper. Existing
encrypted factors retain their original key ID/version. Keep old decrypt keys during approved key
rotation; do not replace a key under an existing ID. Use independently managed 32-byte keys and
the existing keyring; this step adds no KMS integration or automatic key rotation.

Full platform access now requires a session explicitly issued through active TOTP. Recovery-code
login consumes one code and returns `mfa_recovery_required` with a maximum five-minute repair session.
It cannot reach `/me`, dashboard, organization administration or ordinary session-management methods.
Opt-in email OTP returns `email_verified` with a five-minute restricted session. Workspace access
requires TOTP, and authenticator repair requires a trusted recovery proof. Legacy sessions are
rejected, and the migration revokes them.
Frontends must inspect the returned status rather than treating every HTTP 200 as platform access.

For a development email round trip, set `PLATFORM_AUTH_EMAIL_OTP_ENABLED=true` in the API's local
configuration and supply `RESEND_API_KEY` and `RESEND_FROM_EMAIL` on a verified Resend sender domain.
Leave the default off until delivery and authorization checks pass. The send endpoint accepts an
empty POST with the pending challenge cookie and CSRF proof. It sends the branded HTML and plain-text
message to the verified account mailbox. A challenge allows three sends, with a 60-second account
cooldown that also covers replacement challenges. A successful resend supersedes the previous code.
Production still requires the configured single-instance authentication topology.

All management endpoints require the exact admin Origin, approved Host, platform session cookie,
`x-platform-csrf-token` and existing real rate limiter, including the metadata GET. They never accept
a user, organization, role or challenge token in JSON. The separately signed, host-only HttpOnly
`__Host-akiba-platform-step-up` cookie is bound to the admin Origin; local HTTP uses
`akiba-platform-step-up`. Its signing purpose differs from the login cookie. Responses use no-store.

| Endpoint under `/api/v1/platform/auth`  | Required action and result                                                                                |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `POST /step-up/start`                   | Current password plus `operation`, and `factorId` for targeted actions; replaces prior management proofs. |
| `POST /step-up/verify`                  | Existing active TOTP; an unused recovery code may authorize repair only.                                  |
| `GET /mfa/factors`                      | Own factor ID, type, label, status and use/creation times only.                                           |
| `POST /mfa/totp/enroll`                 | Verified `totp_enroll` proof and no active TOTP; bounded label, one-time setup response.                  |
| `POST /mfa/totp/confirm`                | Enrollment cookie plus a six-digit code from the new authenticator.                                       |
| `POST /mfa/factors/:id/replace`         | Verified `totp_replace` proof for this factor; returns pending setup.                                     |
| `POST /mfa/factors/:id/replace/confirm` | Matching pending cookie and new TOTP code; commits replacement.                                           |
| `PATCH /mfa/factors/:id`                | Verified `factor_rename` proof; changes only the bounded label.                                           |
| `DELETE /mfa/factors/:id`               | Verified `totp_remove` proof; current one-factor policy denies final removal with 409.                    |
| `POST /mfa/recovery-codes/regenerate`   | Verified `recovery_regenerate` proof using password and TOTP.                                             |

Ordinary step-up requires current password followed by trusted-factor verification. Proofs bind the
staff identity, session, operation, target, identity/credential/MFA/factor versions, five-minute expiry
and five attempts. Each completed operation consumes its proof. Replacements leave the original
factor active until new TOTP confirmation commits. Starting again supersedes prior management state;
pending setup never authenticates. A recovery login has already consumed a trusted code; fresh
password verification may narrow that recent session directly to enrollment/replacement without
requiring a second recovery code. This permits recovery using the last saved code, but cannot rename,
remove or regenerate codes independently. Account suspension or credential/version changes invalidate
the flow. Loss of all factors and codes requires a future approved recovery process; bootstrap must
never be reopened as an account-recovery shortcut.

One canonical TOTP slot per staff is retained. New secrets have 160-bit entropy, issuer Akiba, SHA1,
six digits, a 30-second period and a one-step drift allowance. AES-256-GCM uses random 12-byte IVs,
authenticated staff/key/version context and a keyring outside PostgreSQL. Only the authorized setup
response contains the manual secret and provisioning URI; never navigate to, log, cache or persist
them in browser storage. Pending encrypted setup expires with its original proof. Confirmation stores
the accepted time step; conditional updates and serializable transactions reject concurrent replay.
The database denies deletion, disabling or unverifying the final active factor for non-revoked staff.

Confirmation and regeneration return ten independent 128-bit recovery codes once. PostgreSQL stores
only HMAC-SHA-256 verifiers under the authentication pepper with a distinct v2 domain, never the TOTP
key. Legacy v1 verifiers remain accepted only in the current generation until rotated. Each successful
use conditionally consumes one verifier, records an audit event and queues a safe security notification.
There is no plaintext retrieval endpoint. Factor changes advance MFA/recovery generations and revoke
all old platform sessions, proofs and unused codes atomically; regeneration does the same explicitly.
Recovery use revokes other sessions. Confirmation/rotation clears cookies and requires fresh TOTP
login; activation itself never issues a privileged session. Rename preserves replay state and assurance.

IdentitySecurityAuditEvent remains append-only and records step-up, enrollment, denied removal,
factor changes and recovery transitions without secrets. PlatformSecurityNotification is a separate
transactional outbox containing approved event, verified recipient and correlation ID. Audit/outbox
failure rolls back sensitive changes. The existing Resend adapter sends fixed templates with the
notification ID as its idempotency key and stores the validated provider message ID for reconciliation.
Queued means queued; provider acceptance means sent, not
confirmed mailbox delivery. After building, an operator can run one bounded batch:

```bash
NODE_ENV=development npm run worker:platform-security
```

The standalone worker loads the selected existing environment and sends at most 20 reserved rows.
Only one worker can reserve a queued row. Provider timeouts or recording failures become uncertain;
a crash can leave sending rows. Neither state is retried automatically. Operators must reconcile
provider state before any reviewed recovery, monitor queue age/failures and arrange scheduling. No
notification secrets or provider responses are printed. Verify sender ownership/DNS and delivery
before enabling management. Production scheduling, reconciliation, retention and delivery monitoring
remain deployment dependencies; the CLI does not create a scheduler or delivery-webhook workflow.

Management errors use the standard problem contract, including `AUTH_REAUTHENTICATION_REQUIRED`,
`AUTH_MFA_INVALID`, `AUTH_MFA_FACTOR_NOT_FOUND`, `AUTH_MFA_FACTOR_CHANGE_DENIED`, `ACCESS_DENIED`,
`VALIDATION_FAILED`, `RATE_LIMITED` and `SERVICE_UNAVAILABLE`. Expired or mismatched management proof
requires restarting reauthentication. Request IDs and safe messages remain centralized. Start/rotation
are limited to three per minute, verification/confirmation to five and other management routes to ten,
in addition to existing global controls. Persisted proof attempts supplement the single-instance
limiter; a distributed durable limiter and outage policy remain required before using replicas.

Future authenticators should implement typed enrollment/assertion verification and persisted replay
or signature-counter policy, with platform and organization authorization domains kept distinct. Safe
metadata already carries a factor type. Passkeys need reviewed registration/assertion challenge scope,
exact origin allowlists, a configured relying-party ID compatible with the admin host, user verification,
credential ownership and counter/backup handling. No passkey routes are implemented; TOTP is not
phishing-resistant. Multi-factor slots require a reviewed schema/policy expansion before allowing removal.

Human validation order: review DB status and SQL diff, deploy the reviewed migration in an exclusive
development window, validate/generate/build `api/db`, then format/lint/typecheck/test/build this API.
The local `file:../db` dependency remains unchanged; refresh installation only if its built package is
stale. Pin CI to the reviewed DB commit as above. Added unit, HTTP and guarded PostgreSQL cases have
not been executed by the agent. First-owner enrollment, managed-owner/BYPASSRLS isolation, operational
delivery, secret custody and live concurrency/rollback verification remain release gates. Step 8 is
partially complete until those checks and the restricted bootstrap enrollment are resolved; Step 9
development may proceed without activating customer or production authentication flows.

## Step 9 audit gate

The Step 9 audit found that the legacy acceptance service assigned active protected ownership from
AAL1 password authentication with no required owner MFA evidence. The service now denies that path
before any write and requires both AAL2 and a recent persisted enrollment step-up timestamp. Existing
unit success fixtures represent future trusted AAL2 evidence; they do not establish a working MFA
enrollment flow. The current enrollment service still issues only restricted AAL1 proof sessions and
does not write stepUpVerifiedAt. Therefore legitimate owner activation is blocked until an actual
organization-owner factor enrollment/verification flow supplies the required evidence. Never stamp
the timestamp on password success, promote assurance manually or reuse platform TOTP records.
Pending invitations remain pending on this rejection; no ownership, invitation consumption or full
organization session is created by acceptance.

Dependent Step 9 implementation stops at this critical gate. Existing organization registration,
lifecycle, invitation and delivery services are retained, but do not constitute the requested complete
approval/onboarding milestone. The schema still lacks a distinct reviewed organization approval
contract and activation readiness checks. Legacy activation endpoints must not be enabled for customer
onboarding on the assumption that this audit supplies those missing checks. Production remains blocked
by managed-owner/RLS limitations, owner MFA and approval prerequisites, unverified migrations,
notification operations and DNS/TLS/reverse-proxy deployment. No database migration, role, external
resource or production state was changed during this audit. New regression tests and all live database
guarantees remain unverified until human checks provide results.

## Step 10 audit gate

The Step 10 audit retains the Step 9 blocker: organization approval/readiness is not represented
separately, and no organization-owner MFA verifier exists. The legacy owner login still requests an
operational AAL1 membership session after password verification; this is not the required privileged
MFA login flow and must not be released as Step 10 authentication. Merely labelling a session AAL2,
copying platform TOTP credentials or bypassing the acceptance gate is not a remedy. Dependent new
login/MFA/profile endpoints remain unimplemented under the milestone's critical-blocker stop rule.
Step 11 account recovery is not ready to build on this incomplete assurance lifecycle.

An independent boundary correction makes the shared slug validator reject final LF, CR and Unicode
line separators. Its former JavaScript dollar anchor accepted a final line terminator, unlike the
registration DTO's absolute-end rule; a reserved name plus a terminator could pass the helper's
exact reserved-name comparison. Regression cases now cover ordinary and every reserved slug with
those suffixes. No live hostname exploit is claimed, and origin/Host checks remain mandatory.

Current source review does not verify remote freshness, live migrations, Neon RLS, DNS/TLS, proxy
routing or delivery operations. Agents have not run npm, Prisma, tests or builds. Production remains
blocked; neither existing application predicates nor owner-role integration tests establish an
independent database-enforced tenant boundary.

## Step 11 prerequisite repair

The Step 11 audit closes the legacy password-only operational owner-session path. OwnerSessionService
now rejects AAL1 membership-session issuance before generating a token or opening a transaction.
Existing operational sessions must carry AAL2 and a persisted MFA timestamp at or after primary
authentication and no later than the verification time; insufficient sessions are denied and marked
invalidated. This also prevents a low-assurance session from gaining operational access through a
later role assignment. Restricted AAL1 invitation-enrollment sessions remain separate and cannot
become active ownership through the acceptance gate. Failed session admission retains the generic
login failure and counts against the existing account/network attempts rather than clearing them.

The current legacy owner login supplies AAL1, so it now fails closed even for a correct password.
This is a deliberate security restriction until genuine organization MFA verification can issue the
appropriate assurance. The internal AAL2 argument is not itself MFA verification; no public route
may promote assurance or manufacture its timestamp. Existing synthetic AAL2 tests do not establish
a working organization MFA flow or production readiness.

Step 11 recovery endpoints remain unimplemented behind the unresolved Step 10 owner-MFA and
approval/readiness prerequisites. No forgot-password response, reset email, reset proof or password
change success is simulated. The existing administrative PasswordCredentialService remains separate
from self-service recovery: it uses the canonical password policy/Argon2id service, locks and versions
the global identity/credential, revokes platform and organization sessions and invalidates pending
proofs with its audit write in one transaction. It is not a public reset-token protocol. A future
password reset must preserve MFA and account/membership state and never issue a session.

No schema, migration, environment secret or delivery configuration changed in this repair. New
regressions exercise the real login/session service boundary, reject insufficient stored assurance
and preserve provisional enrollment. Tests, builds and live database checks have not been run by
the agent. Step 12 public authorization expansion remains gated by these unresolved prerequisites.

## Step 12 audit and authorization repair

Step 11 self-service password recovery remains absent: there are no forgot-password, reset-password
or authenticated change-password HTTP routes, reset-token records or reset-delivery workflow. The
existing administrative credential service is not evidence that those protocols are implemented.
Their request privacy, reset-proof concurrency and delivery requirements cannot be marked passed.

OrganizationAuthorizationService now enforces the same operational assurance floor as
OwnerSessionService during its transaction-level recheck. A matching AAL1 context/session is denied,
as is AAL2 with missing, future or pre-authentication MFA evidence. Rejection occurs before loading
membership grants. Previously this service removed only owner-only permissions from AAL1 grants,
leaving other role-management capabilities available to an internal caller with such a context.
Controller authentication does not replace this service-level check. Valid AAL2 authorization still
rechecks the selected membership, active roles and canonical permission mappings on each operation.

Existing Step 4 custom-role and assignment workflows remain internal. No public role-management
controller, new permission identifier, privilege metadata, database model or migration is added by
this repair. The eight existing organization capability keys remain separate from platform keys;
active role grants union only within the selected organization, and custom roles never inherit the
protected owner-only capability. Organization-specific purpose-bound step-up, complete owner MFA,
approval/readiness and Step 11 recovery remain prerequisites for the requested operational APIs.
Dependent Step 12 implementation is blocked under the brief's prerequisite-verification rule.

Regression cases cover AAL1, absent/future/old MFA evidence and valid AAL2 live grants. They are
authored but not executed. Managed-owner/BYPASSRLS isolation, production deployment/secret management,
distributed throttling, recovery governance and live migration/integration verification remain release
blockers. Final adversarial hardening can inspect these gaps, but Step 13 is not a production sign-off.

## Step 13 review: production NO-GO

Review date: 2026-11-15. Inspected main baselines:
API `34eaf888a7422c0d62c37582e680af20ea05c807` and
DB `06e62b3e220b2b952197f9042a4cd9a4cc4eb8b5`. Cached origin/main matched;
remote freshness was not fetched. Initial working trees were clean. Installed dependencies read from
disk: Nest 11.2.7, TypeScript 5.9.3, Prisma/client 7.10.0, approved sibling DB package 0.2.0.
These are audit baselines, not release approvals. Earlier milestone notes above are historical;
the restrictions and gates below describe the current source.

Implementation status: PARTIALLY COMPLETE. Release: NO-GO. No npm, Prisma, CI, database, dependency
audit, secret-history scanner or deployed HTTP checks were executed by the agent. Source inspection
and authored regression assertions do not establish passing runtime security or formal compliance.

Framework: [OWASP ASVS 5.0.0](https://asvs.owasp.org/downloads/),
[API Security Top 10](https://owasp.org/www-project-api-security/),
[Authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html),
[Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html),
[Authorization](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html),
[Forgot Password](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html),
[Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html),
and [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html).
The matrix maps control themes toward an L2-style baseline; it is not a complete per-requirement
ASVS assessment or certification.

### Findings

| ID      | Severity / affected component                                 | Correction and reproduction evidence                                                                                                                                                                                                                                                                                                                            | Verification / remaining risk                                                                                                                                                                                                                                                                                       |
| ------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AK13-01 | HIGH / API owner login admission                              | Previously admission checked before async work and counted failures later; capacity pruning could evict live counters. `owner-login-attempt.service.ts` now consumes quota synchronously before lookup/hashing, prunes expired entries only, rejects new entries at capacity and never clears counters on success. Controller uses Express's trusted client IP. | New `owner-login-attempt.service.spec.ts` asserts account/network limits, 2 of 20 concurrent admissions, 10,000-key capacity preservation and expiry. Login regression denies exhausted admission before lookup. NOT VERIFIED; restart/replica persistence remains absent and capacity denial affects availability. |
| AK13-02 | LOW / API authority parsing                                   | `request-authority.ts` used a dollar anchor accepting final line terminators before URL normalization. It now requires absolute end. `organization-routing.spec.ts` adds final LF, CR and Unicode separators.                                                                                                                                                   | NOT VERIFIED; no remotely exploitable header injection is claimed. Proxy/header parsing is independently required.                                                                                                                                                                                                  |
| AK13-03 | MEDIUM / API and DB CI                                        | Checkout retained credentials by default for later build/test steps. Every checkout now sets `persist-credentials: false`.                                                                                                                                                                                                                                      | Diff reviewed; CI NOT VERIFIED. This does not make untrusted PR code with secrets safe; token scope, action pinning and runner trust still require review.                                                                                                                                                          |
| AK13-04 | CRITICAL / API organization activation                        | A valid PENDING/SUSPENDED transition could activate without an approval/readiness contract proving verified owner enrollment and MFA. `platform-organization-mutations.service.ts` now rejects valid activation/reactivation with SERVICE_UNAVAILABLE before update/audit. Permission, precondition and invalid-transition checks remain.                       | Unit regressions cover both source states; HTTP regressions deny even a trusted system owner without state writes or success audit. NOT VERIFIED. Activation is intentionally unavailable until readiness is implemented.                                                                                           |
| AK13-05 | CRITICAL requirement / incomplete authentication and recovery | Complete bootstrap, organization MFA/step-up, approval/onboarding, password recovery and public role APIs remain missing or restricted.                                                                                                                                                                                                                         | FAIL as complete milestones. Platform MFA/internal RBAC cannot substitute; keep affected flows closed.                                                                                                                                                                                                              |
| AK13-06 | CRITICAL requirement / DB isolation                           | No reviewed migration supplies tenant RLS policies. Runtime uses the approved managed-owner arrangement; actual effective memberships, BYPASSRLS, ownership and FORCE RLS were not queried.                                                                                                                                                                     | Isolation requirement FAIL from source; live attributes NOT VERIFIED. Requires an approved independently enforced isolation design.                                                                                                                                                                                 |
| AK13-07 | HIGH requirement / production operations                      | Durable shared throttling, deployed routing/TLS, secret custody, sender/queue operations, alerts, incident ownership and demonstrated restore evidence are absent or unverified.                                                                                                                                                                                | NOT VERIFIED; production-wide durable limiter is absent. Release remains blocked.                                                                                                                                                                                                                                   |

Actual runtime BYPASSRLS is explicitly NOT VERIFIED. [PostgreSQL's documentation](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
states that BYPASSRLS bypasses row security; [Neon's role documentation](https://neon.com/docs/manage/roles)
describes elevated managed-role memberships. Neither proves this deployment's exact live attributes.
Composite FKs prevent invalid relationships; query filters and transaction-local tenant settings do
not independently prevent a privileged database identity reading other tenants' rows.

### Threat model

Assets: global users/passwords, platform authority, organization memberships/roles, opaque sessions,
TOTP ciphertext/recovery verifiers, invitations, organizations, audit events and encryption/signing
keys. Reset material and tenant business data are planned assets where their endpoints are absent.
Boundaries: internet/browser, reviewed proxy, Nest API, workers/notification provider, canonical DB
package/Neon, global identity, platform administration and each separate organization.

| Actor / abuse                                                          | Actual source controls and test evidence                                                                                                                  | Residual risk                                                                                         |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Anonymous credential attacker floods work or churns identities         | New admission regressions; bounded Argon2 in `password-hashing.service.ts`; global HTTP limiter.                                                          | Single-process state, restart reset and capacity outage.                                              |
| Malicious tenant admin or compromised account changes tenant IDs/roles | Issued contexts, scoped predicates, live authorization, composite FKs; tenant-security HTTP and organization authorization/access-management unit suites. | Live isolation and complete public RBAC/step-up remain missing/unverified.                            |
| Malicious sibling domain or stolen session changes Host/Origin         | Exact Origin/authority, sealed host-only cookies, selected membership checks; routing/cookie/tenant suites.                                               | Same-origin proxy/DNS/TLS deployment and central-API cookie isolation need operator evidence.         |
| Stolen invitation/pending MFA/recovery proof seeks privileged access   | Purpose-bound digests, expiry/attempt limits, conditional consumption and restricted assurance; MFA/acceptance tests.                                     | Owner MFA/bootstrap completion, reset proofs and all-factor-loss governance remain absent.            |
| Compromised platform operator, worker or CI dependency                 | Explicit platform permissions, activation readiness denial, transactional audit, sanitized logger and checkout credential opt-out.                        | DB owner DDL powers, runner/secret-manager trust and operational incident controls remain unresolved. |

### Source endpoint inventory

Paths are relative to `/api/v1`. This inventories declared controller operations; human HTTP/OpenAPI
tests must confirm runtime registration. Automatic HEAD/OPTIONS and conditional Swagger routes are
not separate business entries. No public Gym, password-reset or role-management controller exists.
Bootstrap and security/invitation workers are CLI-only.

| Methods and paths                                                                                                      | Boundary and authority                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| GET `health/live`                                                                                                      | Public liveness only, no DB readiness.                                                                                           |
| POST `platform/auth/login`                                                                                             | Public credential entry, exact admin Origin; bounded admission/hash work; pending proof only.                                    |
| POST `platform/auth/mfa/email`, `platform/auth/mfa/verify`                                                             | Restricted login challenge plus Origin/CSRF; TOTP for full platform access.                                                      |
| GET `platform/auth/me`, `platform/auth/session`                                                                        | Full platform session and admin Origin.                                                                                          |
| POST `platform/auth/logout`                                                                                            | Public/restricted lifecycle handler; Origin/CSRF and conditional revocation.                                                     |
| POST `platform/auth/step-up/start`, `platform/auth/step-up/verify`                                                     | Gated own full/repair session and action-bound reauthentication.                                                                 |
| GET `platform/auth/mfa/factors`                                                                                        | Gated own full/repair session, Origin and CSRF.                                                                                  |
| POST `platform/auth/mfa/totp/enroll`, `platform/auth/mfa/totp/confirm`                                                 | Session-bound enrollment proof; no bootstrap activation.                                                                         |
| POST `platform/auth/mfa/factors/:id/replace`, `platform/auth/mfa/factors/:id/replace/confirm`                          | Own factor and replacement proof; new factor confirmation.                                                                       |
| PATCH / DELETE `platform/auth/mfa/factors/:id`                                                                         | Own purpose-bound proof; final-factor removal denied.                                                                            |
| POST `platform/auth/mfa/recovery-codes/regenerate`                                                                     | Password/TOTP proof; repair-only sessions denied.                                                                                |
| GET `platform/dashboard/summary`                                                                                       | Full platform session and `platform.dashboard.read`.                                                                             |
| GET `platform/organizations`, GET `platform/organizations/:id`                                                         | `platform.organizations.read`.                                                                                                   |
| POST `platform/organizations`, PATCH `platform/organizations/:id`                                                      | Corresponding create/update permission, Origin/CSRF and durable audit.                                                           |
| POST `platform/organizations/:id/activation`                                                                           | Activate permission, Origin/CSRF/precondition; valid requests blocked by missing readiness.                                      |
| POST `platform/organizations/:id/suspension`, `platform/organizations/:id/archival`                                    | Corresponding suspend/archive permission, Origin/CSRF/precondition and audit.                                                    |
| POST / GET `platform/organizations/:organizationId/owner-invitations`                                                  | Corresponding `platform.organizations.owners.invite` / `.read`, scoped organization.                                             |
| POST `platform/organizations/:organizationId/owner-invitations/:invitationId/delivery`, `.../:invitationId/revocation` | Corresponding `.owners.send-invitation` / `.owners.revoke-invitation`, scoped parents, Origin/CSRF and applicable delivery gate. |
| POST `owner-invitations/preview`, `owner-enrollment/challenges`                                                        | Public restricted proof entry; trusted portal Origin.                                                                            |
| POST `owner/auth/verify`, `owner-enrollment/registrations`                                                             | Invitation-bound credential enrollment; restricted provisional AAL1 only.                                                        |
| POST `owner-enrollment/acceptances`                                                                                    | Enrollment session/CSRF, AAL2 and recent persisted MFA proof; no working owner MFA issuer yet.                                   |
| POST `owner/auth/login`                                                                                                | Public credentials; currently fails closed because AAL1 cannot issue operational access.                                         |
| GET `owner/auth/session`, POST `owner/auth/logout`                                                                     | Own origin-sealed session; logout requires Origin/CSRF and revokes server state.                                                 |
| GET `owner/organizations/:organizationId/dashboard`                                                                    | Full tenant session, selected active organization/membership, scoped owner identity read.                                        |

### Verification matrix and release gates

Statuses below assess the complete requirement; positive source controls do not equal an automated
PASS. Test names identify assertions to execute, not results obtained in this review.

| Framework theme / requirement                                        | Evidence                                                                                                 | Status         | Severity / action                                                           |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------- | --------------------------------------------------------------------------- |
| ASVS authentication / API2: platform credentials and MFA             | Platform login/MFA/session and bootstrap source; crypto/auth HTTP tests.                                 | NOT VERIFIED   | HIGH: execute checks and finish first-owner enrollment.                     |
| ASVS sessions: expiry, revocation, cookies and CSRF                  | Platform/owner session services, cookie/origin guards; session/cookie/tenant suites.                     | NOT VERIFIED   | HIGH: copied-cookie, real revocation and proxy tests.                       |
| ASVS authorization / API1/API5: tenant scope and service enforcement | Tenant and organization authorization, composite schema FKs; tenant and access-management tests.         | NOT VERIFIED   | CRITICAL: live relationships and independent read isolation verification.   |
| ASVS validation / API3: safe DTOs and errors                         | Global ValidationPipe, allowlisted DTOs, exception filter; problem-details and organization HTTP suites. | NOT VERIFIED   | HIGH: malformed/oversized input, mass assignment and redaction tests.       |
| NIST rate limiting / API4: bounded work                              | AK13-01, platform limiter, shared bounded Argon2 service.                                                | NOT VERIFIED   | HIGH: run admission/capacity cases; deliver durable production-wide limits. |
| ASVS MFA management/recovery                                         | Encrypted TOTP, versioned recovery verifiers, proof binding and DB triggers; MFA/guarded DB tests.       | NOT VERIFIED   | HIGH: migration, replay/race and rollback verification.                     |
| Organization MFA, bootstrap completion and password recovery         | Missing owner verifier, completed bootstrap and reset protocol.                                          | FAIL           | CRITICAL: keep affected operations closed; complete missing flows.          |
| Operational role APIs and organization purpose-bound step-up         | Internal workflows exist; public role APIs and organization step-up absent.                              | FAIL           | HIGH: incomplete Step 12 milestone.                                         |
| PostgreSQL/Neon isolation                                            | Tenant RLS policies absent; live role attributes not queried.                                            | FAIL           | CRITICAL: owner-approved least-privilege isolation and independent tests.   |
| API8: CI, dependency and secret controls                             | Credential persistence disabled in both workflows; sanitized logger/config source.                       | NOT VERIFIED   | HIGH: CI, dependency audit and approved redacted secret/history scan.       |
| Notifications, backups and incident operations                       | Adapter/outbox code; no live delivery, restore, monitoring or escalation evidence.                       | NOT VERIFIED   | HIGH: independently demonstrate operations.                                 |
| Inventory business endpoint tests                                    | No inventory endpoints implemented.                                                                      | NOT APPLICABLE | Scope exclusion only; future modules require separate verification.         |

| Mandatory production gate     | Status       | Remaining evidence/action                                                                    |
| ----------------------------- | ------------ | -------------------------------------------------------------------------------------------- |
| 1 Platform authentication     | FAIL         | Complete bootstrap and verify privileged MFA/session paths.                                  |
| 2 Organization authentication | FAIL         | Real owner MFA, approval/readiness and tenant login.                                         |
| 3 Tenant isolation            | FAIL         | Approved independent runtime isolation; live effective privileges/policies and attack tests. |
| 4 Authorization               | FAIL         | Complete role APIs, organization step-up and owner concurrency/invalidation verification.    |
| 5 Account recovery            | FAIL         | Real reset protocol, non-enumeration, MFA preservation and global invalidation tests.        |
| 6 Session security            | NOT VERIFIED | Offline and guarded live cookie/expiry/revocation/proxy checks.                              |
| 7 Abuse protection            | FAIL         | Durable production-wide limiter, outage policy and monitoring.                               |
| 8 Secrets and infrastructure  | NOT VERIFIED | Secret custody, DNS/TLS/proxy, operator/debug surface review.                                |
| 9 Validation and tests        | NOT VERIFIED | Human code checks, dependency/secret review, migrations and live suites.                     |
| 10 Operations                 | NOT VERIFIED | Audit delivery, alerts, incident ownership, demonstrated restore and forward recovery.       |

### Owner decisions and operator checklist

REQUIRES OWNER APPROVAL: a separately scoped non-owner/non-BYPASSRLS runtime identity if needed
for independently enforced isolation. Proposal: inventory effective ownership/grants; review tenant
policies and narrow control-plane/worker access; authorize role/privilege changes; test on the existing
synthetic development branch; verify compatible clients and rollback/forward recovery; then approve
a protected production rollout. No role/grant changes are executed. FORCE RLS alone does not constrain
BYPASSRLS, and the owner connection must not silently remain as an isolation fallback.

Other owner decisions: shared limiter/outage policy, secret manager, sender/provider/reconciliation
operator, same-origin proxy/DNS/TLS architecture, incident/alert ownership, backup access and restore
procedure, CI token scope/action trust, and protected production migration process. No blanket flag
can replace these controls or the missing code.

Before reconsidering GO, the operator must:

1. Record reviewed release SHAs after fixes and commit the DB SHA to `akiba-db-revision.txt`.
2. Complete missing authentication/recovery/role workflows without weakening existing gates.
3. Provision independent peppers/TOTP/invitation keys, real dummy Argon2 hash and reviewed password
   corpus through secret management. Validate exact origins, HTTPS cookies and trusted proxy CIDRs;
   keep bootstrap/delivery/management flags disabled until their own prerequisites pass.
4. Run DB validate/generate/build and offline checks before API checks; run dependency audits and
   an approved redacted history/secret scan. Protect output and review all failures.
5. Review development status/diff, custom SQL/checksums and guarded integration prerequisites. Stop
   workers for live suites. No production SQL until a reviewed deployment is separately approved.
6. Verify same-origin tenant routing, host-only cookies, exact CORS/Origin/CSRF, trusted forwarding,
   cross-tenant copied-cookie rejection and live account/organization/membership revocation.
7. Demonstrate provider acceptance/delivery, queue age monitoring and uncertain-send reconciliation;
   never blindly resend. Demonstrate backup/PITR access and a synthetic restore rehearsal.
8. Record forward-recovery SQL and compatible app rollback; reverting code does not undo migrations.
   Check liveness separately from authenticated DB readiness. Verify redacted audit access, alerts,
   named escalation ownership and compromised-key/session revocation procedures.
9. Supply passing evidence for every gate and independent review before production approval.

Only controlled synthetic non-production development may proceed. Later inventory modules must not
assume incomplete authentication/RBAC/recovery foundations have been delivered or certified.

## Organization owner email verification

`OWNER_AUTH_EMAIL_OTP_ENABLED` defaults to false. Enable it after the reviewed
`20261127140000_organization_owner_email_otp` migration, regenerated DB package, and API deployment
are in place. Use the existing verified Resend sender. Organization challenges and cookies are
separate from Platform Admin authentication. The owner policy uses password plus email OTP and
records that method as `password_email_otp`.

An active owner submits their email and password to `POST /api/v1/owner/auth/login`. The API reports
`OWNER_ACCOUNT_NOT_FOUND` when the selected portal has no eligible owner membership. With a valid
password and an eligible membership in a pending organization, it reports `OWNER_ORGANIZATION_PENDING`.
A wrong password receives the credential error. A verified password for an active organization
sends a six-digit code via Resend and returns a short-lived opaque challenge.
`POST /api/v1/owner/auth/email-otp/verify` consumes that challenge before issuing the session.

The invitee opens a delivered link, starts enrollment, and creates or confirms a password. The
restricted enrollment session can request its own email code and submit it with invitation
acceptance. A code binds to the recipient, portal origin, purpose and credential versions. It
expires within five minutes, allows at most five guesses, and can be consumed once. New codes
replace previous ones and have a minimum one-minute resend interval per organization, account
and purpose.

After first-owner acceptance, an authorized platform administrator can activate a pending
organization from the **Overview** tab. The API requires an accepted invitation, a consumed
enrollment email code and its acceptance audit, and a live eligible owner membership. Activation
commits the status change and the platform audit together. Suspended organization reactivation
remains unavailable.

## Platform subscription plans

Platform staff with the subscription read permission can view published plans, drafts, and scoped
assignment history. The separate management permission authorizes saving and publishing drafts
and assigning published versions. Mutations require platform MFA sessions, CSRF protection,
optimistic revision checks and a durable audit write in the same transaction.

Published versions and their included features stay fixed. Existing organizations keep their
assigned version until an explicit new assignment takes effect or the subscription expires. One
future assignment may be scheduled per organization. Once an assignment takes effect, an expired
or feature-excluding assignment never falls back to the previous plan. Admin forms display and
accept Kigali time. The API accepts offset-qualified timestamps and stores UTC instants.

The tenant endpoint `GET /api/v1/owner/organizations/entitlements` derives the organization from the
verified session and portal origin. It returns feature keys for that tenant only. Platform Admin
can include catalog features in plan drafts and assign published versions manually.

Before API release, deploy the reviewed subscription migration through the database repository's
guarded workflow and commit its reviewed database revision in `akiba-db-revision.txt`. In
development, publish a plan with Roles & Permissions and one without it, assign each to a different
active organization, and verify the two isolated tenant entitlement responses. Repeat with a
scheduled change and an expired assignment, then verify that an unprivileged platform session and
an unrelated tenant cannot inspect or mutate subscription records.

### Organization Roles & Permissions

The tenant roles workspace reads only the active organization bound to the verified portal session.
Role endpoints require the effective plan feature and the live operation permission. Mutation
requests also require the owner-context CSRF proof, an enabled `ORGANIZATION_ROLES_WRITES_ENABLED`
setting, and expected role or membership versions where applicable. The setting defaults to
`false`. Keep writes disabled until the authorized development checks for scoped lookups,
delegation, protected Owner authorization, and downgrade behavior have passed.

The role editor works with existing active organization memberships and verified credentials.
It creates no new users or invitations. When the role feature becomes unavailable, stored custom
roles and assignments remain available for reevaluation on a later entitled plan. Their grants
pause on the next server authorization check. Protected Owner grants remain available.
Administrators review a bounded teammate preview and an aggregate affected-capability list before
saving a downgrade or a plan expiry that pauses custom grants. The API recomputes the preview
under the same organization lock used by role mutations and rejects stale confirmation.

Run the offline API checks before rollout. On an approved development target, exercise the
same role request as an entitled owner, an owner on a plan without the feature, a member lacking
the operation grant, and a member in another organization. Then confirm a plan downgrade pauses
an assigned grant without deleting the assignment or blocking the Owner, and that an entitlement
restoration resumes eligible grants.

### Organization team management

The signed-in organization’s team endpoints live under `/api/v1/owner/organizations/team`.
`GET /members` lists memberships and directory-only employees with a bounded UUID cursor.
`POST /employees` saves a directory record without creating an identity, granting access, or
sending email. The protected Owner can update or remove records through `/employees/:employeeId`.
Revoke an outstanding invitation before removing an employee. `PATCH /members/:memberId/status`
uses the existing versioned, audited lifecycle and revokes affected sessions. For role changes
after onboarding, use `POST /api/v1/owner/organizations/roles/:roleId/assignments`.

The protected Owner can list, create, and revoke invitations using `/invitations`. Creation
requires an active custom role, the effective Roles & Permissions entitlement, role writes,
and organization email OTP. Resend delivery runs outside the reservation transaction. If delivery
is unconfirmed, the code cannot be redeemed. Revoke an outstanding invitation before replacing it.

Accept by posting the emailed code and an initial password to `/api/v1/team-enrollment/accept`
from the same approved organization portal origin. The code expires in 24 hours. Acceptance
binds the invited email and selected role to a new identity and requires normal password and
email OTP sign-in afterward. Existing identities retain their credentials and cannot redeem
this new-account flow. Acceptance replaces a matching directory record in the same transaction,
preserving its name and phone. Apply the team invitation, contact fields, and employee roster
migrations before deploying these routes.

#### Team profile photos

From an existing teammate’s profile, an organization owner can save an international phone number
and an optional photo. Configure Cloudinary dynamic folders and set `CLOUDINARY_CLOUD_NAME`,
`CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` in the API environment. All API instances sharing
a database must use the same Cloudinary product environment. Keep the credentials on the API.
Without credentials, phone edits work and photo uploads are unavailable.

Uploads are saved as authenticated 384 × 384 JPEGs in **Media Library → akiba → team-management**
with UUID-based names. The portal fetches photos through the tenant-authenticated API. On member
revocation or photo replacement, the database immediately detaches the photo and durably queues
its deletion. A configured API instance drains the queue every 15 seconds. Transient failures
are retried with backoff. Investigate `team_photo_cleanup_retry_limit` and retained jobs with
`attempts = 10` through the approved database operations process.

Apply the reviewed team profiles migration before deploying the API. Verify upload, replacement,
and deletion with a synthetic teammate, confirm the asset disappears in Cloudinary, and confirm
a different organization cannot read it.

### Organization catalog and business activity

`GET /api/v1/owner/organizations/catalog` lists products and services for the signed-in
organization. It uses a 25-item cursor, prefix search by name or SKU, and type and status filters.
Catalog read and write operations require `organization.catalog.read` and
`organization.catalog.manage`, respectively. Writes use the verified organization session and
CSRF protection. Edits and archives require the current record version. SKUs are unique within
each organization and remain reserved after archiving.

`GET /api/v1/owner/organizations/audit-logs/business` requires
`organization.audit.business.read`. Catalog creation, edits, and archiving record the verified
actor and changed fields in the same transaction. The history supports prefix search by item or
actor, action filters, and date filters in Kigali time. Apply the reviewed catalog migration
before deploying these routes.

### Organization inventory

`GET /api/v1/owner/organizations/inventory` finds active products by name or SKU.
`GET /api/v1/owner/organizations/inventory/:productId` returns branch balances and movement
history in independently paginated sets of up to 25. Both require `organization.stock.read`.
`POST /api/v1/owner/organizations/inventory/:productId/movements` requires
`organization.stock.manage`. Post a receipt, issue, transfer, or waste movement with a UUID
operation ID, branch codes, a reason, and a positive decimal quantity with up to three fractional
digits.

Posting requires an active product and active branches. A transfer debits one branch and
credits another in the same transaction. The ledger, balances, and actor-attributed audit
entry commit together. Reusing an operation ID with the same actor and data confirms the
original movement. Reusing it for a different request returns a conflict. Products and branches
with remaining stock cannot be archived, and a product with movement history keeps its type
and unit. Create branches through the existing Branches feature.

Apply the reviewed stock migration before deploying the API. On development, verify receipts,
concurrent issues, insufficient stock, transfers, replays, and rejected cross-organization IDs
with synthetic records before rolling out the portal.

#### Synthetic inventory dataset

Preview the January through December 3, 2026 demo dataset offline, then export it for review:

```bash
npm run --silent inventory:demo -- --through 2026-12-03
npm run --silent inventory:demo -- --through 2026-12-03 --json > /tmp/akiba-inventory-demo.json
```

The generator produces 250 products, 1,000 receipts, and 1,250 issues across three fictional branch
codes. It replays movements in order and includes expected on-hand quantities and dated lots for
reconciliation. Day and month boundaries use Kigali time. Keep the exact `--through` date when
regenerating an export so its movement IDs stay stable. The export contains no tenant IDs, actor IDs,
credentials, or audit events. The generator runs offline.

**Import into development**

1. Verify migration status using the sibling `akiba-db` checkout and its guarded development
   workflow. Configure the API `.env.local` for the same approved development endpoint. Use a
   dedicated active organization with slug `akiba-inventory-demo`. Its display name can differ.
   Create active branches with codes `demo-central`, `demo-east`, and `demo-west` through the
   Branches workspace. Keep other writes to the demo organization stopped during import.
2. Sign in to that organization as its verified owner. Retrieve the value of the
   `akiba-owner-session` cookie from the development portal in your browser's local developer tools.
   Use `__Host-akiba-owner-session` if running the local portal with secure cookies. Keep the value
   private and input it at the hidden terminal prompt. Use `--origin` with the tenant portal origin
   if the development environment uses tenant subdomains.
3. Build the API and import the first five products. The command generates the reviewed dataset
   directly and accepts no external JSON file or arbitrary organization identifier.

   ```zsh
   npm run build
   read -rs 'inventory_demo_cookie?Paste the demo owner session cookie value: '
   printf '\n'
   printf '%s\n' "$inventory_demo_cookie" | env -u NODE_ENV -u DATABASE_URL -u DIRECT_DATABASE_URL npm run inventory:demo:import -- --apply --sample
   unset inventory_demo_cookie
   ```

4. Confirm the sample reports 5 products, 45 movements, and 10 reconciled balances. Reload Products
   & Services and Inventory in the development portal while signed in to `Akiba Inventory Demo`.
   Repeat the command with a valid session for the same owner and omit `--sample` to apply all
   250 products and 2,250 movements. The full import is available after the final movement at
   18:00 Kigali time on December 3, 2026. Verify that it reports 500 reconciled balances.

The importer verifies the approved Neon development connection before loading the API. It preserves
the original movement dates, records the authenticated owner and the actual import time in the audit
history, and commits each product or movement with its audit event. Resume an interrupted run with
the same owner and target. The run rejects unrelated catalog records or movements in that tenant
and compares the committed ledger count, audit count, stock balances, and dated lots to the export.

#### Expiry, low stock, and waste

Receipts may carry an `expiresOn` date. A lot groups stock for the same product, branch, and expiry
date. Earlier eligible dates are used first for issues and transfers, followed by undated stock.
Transfers preserve the dates. Stock stays usable through its expiry date in Kigali and becomes
unavailable for issues and transfers the following day. Existing balances start as undated stock.

Post `kind: "waste"` with a source branch and a reason to discard stock. Supply `expiresOn` to
discard that dated lot, or omit it for undated stock. Waste reduces the on-hand balance and
records the verified actor, reason, quantity, branch, and selected expiry. Expiry allocations share
the movement’s transaction and are append-only. Reuse the operation ID on an uncertain submission.

Use `PATCH /api/v1/owner/organizations/inventory/:productId/threshold` with a branch code and
a decimal-string `quantity` to configure low stock for that branch. Send `null` to clear it.
The `GET /api/v1/owner/organizations/inventory/alerts` view shows balances at or below the
threshold, excluding expired stock from usable stock, and highlights lots expiring within 30 days.
Alerts are shown in the portal. Threshold edits are audited and require `organization.stock.manage`.

Review and apply the expiry migration before deploying this API. Drain Phase 2 API instances before
enabling dated stock so all writers use expiry-aware allocation. Once dated stock exists, keep
expiry-aware stock writers in place during any rollback. Verify date boundaries, transfers, expiry
allocation, waste, and threshold changes on the approved development branch before rollout.

#### Movement reports and reconciliation

From **Inventory**, open a product and choose **Report** or **Reconcile** on a branch row.
`GET /api/v1/owner/organizations/inventory/:productId/report` accepts `branch`, `from`, and `to`.
Both dates are inclusive Kigali calendar dates and the range is limited to 90 days. This endpoint
requires the Advanced reports entitlement and both `organization.stock.read` and
`organization.reports.read`. The response separates receipts, issues, transfers into or out of
the selected branch, and waste. Quantities and signed net change are decimal strings.

`GET /api/v1/owner/organizations/inventory/:productId/reconciliation` accepts `branch` and an
optional `after` expiry-date cursor. It requires `organization.stock.read`. It compares all
committed movements and their expiry allocations with the recorded on-hand balance and dated lots
in a single repeatable-read snapshot. The total mismatch count covers every date, and each page
shows up to 25 mismatches. The endpoint compares system records and leaves quantities unchanged.
Use a physical count and the audit history to investigate a discrepancy.

**Release verification**

1. Apply and verify the reviewed reporting index migration on the approved development database.
   With representative synthetic stock volumes, capture `EXPLAIN (ANALYZE, BUFFERS)` for the
   two stock movement directions using the same organization, product, branch, and date predicates
   as the API. Capture the same scans without the time predicates for reconciliation. Review rows
   scanned, chosen indexes, and execution time. Record endpoint response times with concurrent writers
   and confirm the report endpoints return a safe temporary failure if the six-second SQL limit is hit.
2. In development, receive 10 dated units and 5 undated units into branch A. Transfer 4 dated
   units to B, issue 2 dated units from A, then discard 1 dated unit at B. The report should
   show A net +9 and B net +3 when the date range includes all movements. Reconciliation should
   show 9 on hand at A and 3 at B, with dated balances of 4 and 3 respectively. Verify a receipt
   just before Kigali midnight appears only in its own date range, and verify both tenant
   isolation and permission enforcement. A stock reader without Advanced reports can reconcile.
3. Once those checks and CI pass, apply the reviewed DB migration, deploy the API, then roll out
   the portal. Smoke-test the reports with an authorized account. Plan the index build for a window
   that can accommodate a short write lock on the movement table. The new indexes can stay in place
   if the portal or report API needs a rollback. Keep the Phase 3 expiry-aware stock writer active.

### Organization plan features

Platform Admin can add Advanced reports, Branches and Audit log exports to a plan draft. Publish
the draft and assign the published version to an active organization to make its features effective.
An existing plan version retains its original feature set.

- **Advanced reports** shows membership and active custom-role totals plus the last 30 days of
  authorization and branch activity. Access requires `organization.reports.read`.
- **Branches** provides a scoped location directory. Viewing, creating and archiving require
  separate `organization.branches.*` permissions. Archived entries retain their codes and history.
- **Audit log exports** exposes 90 days of authorization and branch events with a limit of 100
  events per page. The organization portal downloads a CSV page using `organization.audit.export`.
  The export excludes names, email addresses, credentials and raw request data.

The effective plan and live grant are checked on each operation. The database migration must be
reviewed and applied before deploying this API revision. On approved development data, verify
feature access with an entitled owner, a member with limited grants, an owner on a plan without
the feature, and a second entitled organization. Verify an entitlement loss blocks access and
restoring it retains branch and audit history.
