# Sokosumi Core API

Core API service for Sokosumi, built with Hono and Node.js.

## Getting Started

### Prerequisites

- Node.js 26.x (see `engines` in `package.json`)
- pnpm (workspace package manager)

### Installation

Install dependencies from the monorepo root:

```sh
pnpm install
```

### Development

Start the development server with hot reload:

```sh
pnpm portless:dev   # from repo root; web + core
pnpm portless:core  # Core only (named Web URL still injected)
pnpm core:dev       # classic http://localhost:8787
```

Portless URL: `pnpm portless:url core` (git worktrees prefix the branch; Grok copies prefix the directory). OpenAPI at `$CORE_URL/v1/openapi.json`.

### Production

Build and run the production server:

```sh
pnpm --filter core build
pnpm --filter core start
```

## Environment Configuration

Configuration is validated at startup with Zod (`src/config/env.ts`). Copy `apps/core/.env.example` to `.env` and fill in values.

Set `X_CLIENT_ID` and `X_CLIENT_SECRET` on Core to enable X sign-in and sign-up. The [X sign-in setup wizard](../../scripts/setup-x-sign-in.sh) configures the app, callback URLs and Vercel environments. See [ADR 0091](../../docs/adr/0091-x-sign-in-requires-a-confirmed-email.md) for email confirmation and linking behavior.

Set `CLAUDE_SIGN_IN_CLIENT_ID` and `CLAUDE_SIGN_IN_CLIENT_SECRET` on Core to enable Sign in with Claude for CMO.xyz's MCP server. The [Claude sign-in setup wizard](../../scripts/setup-claude-sign-in.sh) creates the Claude Console OAuth app and sets the Vercel values. See [ADR 0097](../../docs/adr/0097-sign-in-with-claude-for-cmo-mcp.md) for `idp_hint`, consent and linking behavior.

### Automatic ad evaluations

`AD_EVALS_ENABLED=true` enables background evaluation of newly settled curated-model images. It defaults to `false`; `AD_EVALS_PAUSED=true` is the kill switch. Both flags are checked again before the judge call. Changing deployment configuration takes a redeploy.

`AD_EVALS_WORKSPACE_DAILY_LIMIT` defaults to 100 evaluations per workspace. `AD_EVALS_GLOBAL_DAILY_USD` defaults to $10 across all workspaces. Zero stops admissions. Days start at midnight UTC. Each call reserves $0.25 atomically before spending; concurrent workers share the same budget. Known cost replaces the reservation, while failures and unknown costs keep it. Daily counters survive ad/project deletion; the global counter also survives workspace deletion. Reservations stay on their admission day, including when a call finishes after midnight. Monitor provider pricing before changing the judge or its input limits.

The versioned judge makes one bounded AI Gateway vision call with EU routing, zero retention and prompt training disabled. Images are resized privately in Core; reference photos use the existing Files access checks. No public image URLs are created. Results are workspace-owned and this PR adds no internal data sharing or UI. Images below a 1080 px short side fail the supported-placement size check. `logo_present` is N/A unless the brief asks the generator for a logo. Text matching is skipped for cutouts, explicit no-text briefs and headlines added later at export. When a prompt snapshot is missing, the eval is skipped.

Evaluation is best effort through Core's existing `waitUntil` mechanism, after the asset transaction commits. There is no backfill or automatic retry after a failed or interrupted judge call; its reserved row prevents duplicate spend for the same asset and rubric. A rubric version change permits a new evaluation.

### Required (typical local setup)

| Variable                           | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                     | Postgres connection string (Neon pooled URL at runtime on Vercel)                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `DATABASE_URL_UNPOOLED`            | Set by GitHub Actions for Preview and the Neon integration for Production. Non-pooler URL used by `prisma migrate deploy` during the Core build. Not required for local Postgres                                                                                                                                                                                                                                                                                                   |
| `DATABASE_SCHEMA_SHARED`           | Schema of the `shared` tables. Default `public`, today's layout; a lowercase identifier. Leave unset until the move                                                                                                                                                                                                                                                                                                                                                                |
| `DATABASE_SCHEMA_MAINNET`          | Schema of the Mainnet tables. Default `public`, today's layout; a lowercase identifier. Leave unset until the move                                                                                                                                                                                                                                                                                                                                                                 |
| `DATABASE_SCHEMA_PREPROD`          | Schema of the Preprod tables. Default `public`, today's layout; a lowercase identifier. Leave unset until the move. The three names are all `public`, or all different and none `public`; otherwise Core refuses to start and the deploy fails                                                                                                                                                                                                                                     |
| `NETWORK_PREPROD_ENABLED`          | Preprod, the second Network, on (`true`) or off (default). Allowed on only while the three `DATABASE_SCHEMA_*` names are all different and none is `public`, or Core refuses to start and the deploy fails. Off, the Preprod database client cannot be obtained. Read at start: changing it takes a redeploy. A permanent switch, not a migration aid: switching it off keeps the `preprod` schema and its data. Not the deployment's `NETWORK`                                    |
| `BETTER_AUTH_SECRET`               | Better Auth server secret (sessions, cookies, OAuth state) and the key for stored OAuth provider tokens. Do not replace it in place, or stored tokens become unreadable; rotate by setting `BETTER_AUTH_SECRETS` (`2:<new>,1:<old>`) and keeping this value. Independent of web `APP_SIGNING_SECRET`                                                                                                                                                                               |
| `OAUTH_PROXY_SECRET`               | Vercel only, 32+ characters, one value shared by Production and Preview. Previews sign in with Google and Microsoft through production Core (`oAuthProxy`), which encrypts the hand-off with this key. Needed because `BETTER_AUTH_SECRET` differs between the two environments; unset, the proxy falls back to that secret and preview social sign-in fails with `state_mismatch`. Production rejects the proxy completion endpoints, so the key cannot mint a production session |
| `BETTER_AUTH_URL`                  | Public base URL of **this** Core deployment (e.g. `http://localhost:8787`). Used as Better Auth `baseURL` when not on Vercel Preview                                                                                                                                                                                                                                                                                                                                               |
| `BETTER_AUTH_COOKIE_DOMAIN`        | Optional shared cookie domain for Better Auth cross-subdomain cookies. Leave unset on localhost; set it explicitly in deployed environments that need shared auth cookies                                                                                                                                                                                                                                                                                                          |
| `RESEND_API_KEY`                   | Resend API key for transactional email                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `RESEND_FROM_EMAIL`                | From-address for transactional email (default `noreply@sokosumi.com`)                                                                                                                                                                                                                                                                                                                                                                                                              |
| `CMO_HIRE_ALLOWLIST`               | Who may hire Cuso while CMO is invite-only: full emails (`lena@harborbikes.com`) and domains with a leading `@` (`@nmkr.io`), comma-separated, case-insensitive. Matched against the email Core holds for the account, and only once it is verified. Unset or empty means nobody may hire; everyone who already works with a Cuso keeps using CMO. Changing it takes a redeploy.                                                                                                   |
| `CMO_SUBSCRIPTION_SKIP_ALLOWLIST`  | Testers who may continue a Cuso without a CMO subscription: his Project gets 50,000 Tester credits (`POST /v1/cmo/projects/{projectId}/skip-subscription`). Same form as `CMO_HIRE_ALLOWLIST`, but only a verified email counts (Google and Microsoft sign-ins are verified; an email sign-up once its code is confirmed). Unset or empty means nobody.                                                                                                                            |
| `CMO_OAUTH_CLIENT_ID`              | CMO's OAuth client id. Only a token of this client may write through `/v1/cmo/**`; anything else gets 403 `cmo_client_required`. Unset refuses every such write; reads stay open (ADR 0066).                                                                                                                                                                                                                                                                                       |
| `POLAR_ACCESS_TOKEN`               | Optional Polar organization access token for CMO plans and Project top-ups (ADR 0068). Needs `POLAR_WEBHOOK_SECRET` (webhook signing secret) and `POLAR_ENVIRONMENT` (`sandbox` or `production`) too; until all three are set the Polar routes and `POST /v1/webhooks/polar` return 503. Set them with the [Polar setup script](#polar-setup-cmo-plans).                                                                                                                           |
| `NEWSLETTER_FROM_DOMAIN`           | Optional fallback newsletter sending hostname, e.g. `news.sokosumi.com`, used until a project verifies its own sending domain. Never falls back to transactional email configuration.                                                                                                                                                                                                                                                                                              |
| `RESEND_NEWSLETTER_WEBHOOK_SECRET` | Optional Resend webhook signing secret (`whsec_...`) for `POST /v1/webhooks/resend/newsletter`. The endpoint returns 503 until configured.                                                                                                                                                                                                                                                                                                                                         |
| `DOMAIN_CONNECT_PRIVATE_KEY`       | Optional RSA private key (PEM) signing Domain Connect apply URLs for newsletter sending domains. Unset hides one-click DNS setup.                                                                                                                                                                                                                                                                                                                                                  |
| `MAINNET_PAYMENT_API_URL`          | Mainnet Masumi payment endpoint                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `MAINNET_PAYMENT_API_KEY`          | Mainnet Masumi payment key                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `PREPROD_PAYMENT_API_URL`          | Preprod Masumi payment endpoint                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `PREPROD_PAYMENT_API_KEY`          | Preprod Masumi payment key                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `MAINNET_REGISTRY_API_URL`         | Mainnet Masumi registry endpoint                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `MAINNET_REGISTRY_API_KEY`         | Mainnet Masumi registry key                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `PREPROD_REGISTRY_API_URL`         | Preprod Masumi registry endpoint                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `PREPROD_REGISTRY_API_KEY`         | Preprod Masumi registry key                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `STRIPE_SECRET_KEY`                | Stripe server secret                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `ABLY_PUBLISH_ONLY_KEY`            | Ably publish key                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `ABLY_SUBSCRIBE_ONLY_KEY`          | Ably key for minting client TokenRequests (`POST /v1/realtime/ably-token`); must allow subscribe on app channels and `presence`+`subscribe` on `presence:org_*` (ADR-0003)                                                                                                                                                                                                                                                                                                         |

`PORT` defaults to `8787`. See `.env.example` and `env.ts` for the full list (webhooks, OpenRouter keys, cron, blob storage, etc.).

### Soko Bot GitHub access

Register a [GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app) for read-only access. To offer writes, register a second app. Use a separate [custom Composio GitHub OAuth2 config](https://docs.composio.dev/toolkits/github) for each app's client ID and secret. Set the GitHub callback URL to the OAuth redirect URI shown by Composio. Keep installation and OAuth authorization separate. Leave account and organization permissions off.

| Access                    | Repository permissions                                                         | Core variables                                                            |
| ------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| Read only (required)      | Metadata, Contents, Issues and Pull requests set to read                       | `GITHUB_READ_ONLY_APP_SLUG`, `COMPOSIO_GITHUB_READ_ONLY_AUTH_CONFIG_ID`   |
| Read and write (optional) | Metadata set to read, Contents, Issues and Pull requests set to read and write | `GITHUB_READ_WRITE_APP_SLUG`, `COMPOSIO_GITHUB_READ_WRITE_AUTH_CONFIG_ID` |

Use the slug from `https://github.com/apps/<slug>` and the matching custom config ID from the same project as `COMPOSIO_API_KEY`. Keep these pairs stable. Never repurpose a reader config for writes. Missing or duplicate reader settings disable the GitHub App option. Personal accounts can also explicitly choose standard Composio OAuth. Its GitHub grant may include writes across all repositories. Sokosumi allows only approved read tools for those accounts. A failed GitHub App authorization never switches to standard OAuth.

1. In the assistant's connected accounts, choose GitHub and the access level. Open the repository link, install or configure the selected app and choose **Only select repositories**. Return to Sokosumi to authorize.
2. GitHub grants the intersection of the user's access and the app's installations. Repository choices apply across bots using that user and app. Public content can remain readable. To change repositories, edit the installation on GitHub.
3. Existing active managed accounts on personal assistants can be reused. Shared bots require a GitHub App for direct GitHub tools. A working scoped account stays selected until the replacement passes verification. To withdraw an old grant, revoke it in GitHub settings.

In **Connections**, GitHub sets up a personal account in the current workspace. In a saved SEO audit, choose **GitHub connection** below **Analytics connections** to authorize one repository. Any audit viewer can connect their own personal account, even while a grant exists. Viewers can see the approved repository and connection status. They cannot browse the account or replace an existing grant. Only the member who connected an eligible personal or workspace bot account can select it. Reusing an existing shared bot leaves its other permissions unchanged.

Each subsequent full audit can compare the README with the approved pages until the connector or a workspace administrator removes the permission. Core checks membership, the selected account and the repository ID. The worker receives findings only. The audit stores no token or README content. Removing audit access leaves the connection intact. The one-time CMO file comparison remains separate.

Before rollout, verify both access levels with a selected and an unselected private repository. Confirm that a read-only connection cannot create an issue, and that reconnecting with read-only access removes write tools.

### Project social accounts

Project social accounts are available for X, YouTube, LinkedIn, Instagram, and
Facebook. Mainnet utxo projects also support TikTok. Connect accounts from the Project’s **Social**
page. The same connection supports reconnection, replacement, and disconnection. Publishing
and scheduling work on every connected provider: the composer and the API
apply the chosen account's rules (text limits, per-provider image limits including
up to 20 images on X, or one GIF or one video where supported,
Instagram needs media, YouTube needs a video, LinkedIn and YouTube
need text). Each provider's auth config must carry its publishing scope before
posts can go out; publishing fails with a clear permission error until then.

Set `COMPOSIO_API_KEY` and a separate auth-config ID for each Composio provider
on the Core deployment. Create each OAuth configuration in the same Composio
environment as that API key. Omit unconfigured variables; connecting that
provider returns a setup error without starting authorization.

| Provider                         | Composio toolkit  | Core environment variable           | Identity access                                    | Publishing scope                                                                              |
| -------------------------------- | ----------------- | ----------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| X                                | `twitter`         | `COMPOSIO_X_AUTH_CONFIG_ID`         | Existing custom OAuth configuration (`users.read`) | —                                                                                             |
| Legacy TikTok                    | `tiktok`          | `ZERNIO_API_KEY`                    | TikTok                                             | Server-side Zernio key for account linking and publishing. See [TikTok setup](#tiktok-setup). |
| `COMPOSIO_TIKTOK_AUTH_CONFIG_ID` | `user.info.basic` | `video.publish`                     |
| Instagram                        | `instagram`       | `COMPOSIO_INSTAGRAM_AUTH_CONFIG_ID` | `instagram_business_basic`                         | `instagram_business_content_publish`                                                          |
| LinkedIn                         | `linkedin`        | `COMPOSIO_LINKEDIN_AUTH_CONFIG_ID`  | `openid`, `profile`                                | `w_member_social`                                                                             |
| Facebook                         | `facebook`        | `COMPOSIO_FACEBOOK_AUTH_CONFIG_ID`  | `public_profile`                                   | `pages_show_list`, `pages_manage_posts`, `pages_read_engagement`                              |
| YouTube                          | `youtube`         | `COMPOSIO_YOUTUBE_AUTH_CONFIG_ID`   | `https://www.googleapis.com/auth/youtube.readonly` | `https://www.googleapis.com/auth/youtube.upload`                                              |

Use the provider OAuth callback shown by Composio when registering your OAuth
app. The Sokosumi return URL is `<web-origin>/composio/callback`; it redeems the
one-use Composio session before Core verifies the account against the stored
provider, auth configuration, and connecting user. Accounts are shared only
with the Project’s Core executor. Tokens remain in Composio.

A Composio Connect Link is a bearer link: whoever opens it attaches their own
provider account. Only the `complete_auth` call (`completeComposioAuth` in
`src/clients/composio.client.ts`) binds the connection to the signed-in user.
Turning on the Composio project's callback verifier holds every connection
until that endpoint answers, so deploy Core first and turn the verifier on second.

Account types and setup requirements:

- New TikTok connections use [Zernio](https://docs.zernio.com/platforms/tiktok). Existing Composio sandbox connections use their original credentials and private audience.
- [Instagram](https://docs.composio.dev/toolkits/instagram) supports Business and
  Creator accounts, not Personal accounts.
- [LinkedIn](https://docs.composio.dev/toolkits/linkedin) connects the authorizing
  member and publishes as that person. [Facebook](https://docs.composio.dev/toolkits/facebook)
  binds the connection to the Page the account manages; it requires exactly one
  managed Page and rejects accounts with none or several instead of choosing one.
- [YouTube](https://docs.composio.dev/toolkits/youtube) connects a channel. The
  identity lookup requires exactly one authenticated channel; it rejects missing
  or ambiguous channel identities instead of selecting one silently.

Live OAuth requires configured provider apps and accounts. Unit tests use
provider-response fixtures and do not replace a live authorization check.

#### Vercel environment for Social publishing

Set these on the **Core** Vercel project, for Production and for Preview.
Preview may point at a separate Composio project, but every auth-config ID must
come from the same Composio project as that environment's API key. Redeploy
Core after changing them. The **Web** project needs no new variables.

| Variable                                   | Required       | Value                                                                                                                                                                                |
| ------------------------------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `COMPOSIO_API_KEY`                         | Yes            | Composio project API key (starts with `ak_`). Mark it sensitive.                                                                                                                     |
| `COMPOSIO_X_AUTH_CONFIG_ID`                | Per provider   | Composio auth-config ID (`ac_…`) for X.                                                                                                                                              |
| `COMPOSIO_TIKTOK_AUTH_CONFIG_ID`           | Per provider   | Auth-config ID for existing Composio TikTok connections. See [TikTok setup](#tiktok-setup).                                                                                          |
| `COMPOSIO_INSTAGRAM_AUTH_CONFIG_ID`        | Per provider   | Auth-config ID for Instagram.                                                                                                                                                        |
| `COMPOSIO_LINKEDIN_AUTH_CONFIG_ID`         | Per provider   | Auth-config ID for LinkedIn.                                                                                                                                                         |
| `COMPOSIO_FACEBOOK_AUTH_CONFIG_ID`         | Per provider   | Auth-config ID for Facebook.                                                                                                                                                         |
| `COMPOSIO_YOUTUBE_AUTH_CONFIG_ID`          | Per provider   | Auth-config ID for YouTube.                                                                                                                                                          |
| `COMPOSIO_GOOGLEADS_AUTH_CONFIG_ID`        | Per provider   | Auth-config ID for Google Ads (Ads management).                                                                                                                                      |
| `COMPOSIO_METAADS_AUTH_CONFIG_ID`          | Per provider   | Auth-config ID for Meta Ads (Ads management).                                                                                                                                        |
| `COMPOSIO_DATAFORSEO_CONNECTED_ACCOUNT_ID` | No             | Platform DataForSEO connected-account ID for Ads market lookups.                                                                                                                     |
| `COMPOSIO_API_BASE_URL`                    | No             | Leave unset to use Composio's default API.                                                                                                                                           |
| `COMPOSIO_WEBHOOK_SECRET`                  | No             | Secret of the Composio project webhook subscription pointing at `/v1/webhooks/composio`. Set, synced calendars get change notifications (ADR 0089).                                  |
| `CRON_SECRET`                              | Yes            | Vercel sends it to `/sync/social-posts-publish`, the every-minute cron in `vercel.json` that publishes due posts. Without it every run returns 401 and scheduled posts never go out. |
| `BLOB_READ_WRITE_TOKEN`                    | Yes, for media | The Drive store that post attachments live in. Instagram, Facebook, TikTok, and LinkedIn video fetch the attachment by its public Blob URL, so the store must be public.             |

An enabled provider whose `COMPOSIO_<PROVIDER>_AUTH_CONFIG_ID` is unset stays visible in
the connect menu, and choosing it returns "This integration is not configured
yet" without starting OAuth. Social scheduling is public.
`socialProvidersForWorkspace` in `packages/utils/src/social-post.ts`
(`@sokosumi/utils`) returns `SOCIAL_PUBLIC_PROVIDERS` (X, YouTube, LinkedIn,
Instagram, and Facebook) for every workspace, including `utxo`. The mainnet `utxo` workspace also receives TikTok. Only those enabled
providers can connect, create, edit, schedule, approve, publish, duplicate, or
recycle posts; other providers show Coming soon. Existing disabled-provider posts
fail when due with that reason without contacting the platform, preserving their
content and history. Ads remains restricted to `utxo`.

Newsletters require a project in the beta organization's workspace;
membership alone does not enable newsletters in another workspace. The beta organization slug for each feature is `utxo`,
defined in `BETA_ORGANIZATION_SLUGS` in `@sokosumi/utils`, not an environment
variable. Public newsletter pages and subscription links remain anonymous for
beta newsletters. Other workspaces' newsletters return not found, do not appear
on calendars, and are skipped by the sender without changing their state.
Unsubscribe links are never gated, so anyone who received an issue can always
leave the list.

#### TikTok setup

New TikTok connections and explicit replacements in the mainnet utxo workspace use Zernio. Configure `ZERNIO_API_KEY` on the Core deployment with read/write Accounts and Publishing permissions. Analytics permission enables performance reporting. Set the key separately for the intended preview branch and Production. Redeploy Core after changing its environment.

Open the project's **Social posts → Accounts → Connect account → TikTok**. Core creates an isolated Zernio profile and verifies the authorized TikTok identity before attaching it to the project. The browser returns to the initiating Web origin at `/zernio/callback`. TikTok's OAuth app and provider redirect are managed by Zernio.

For **Post now**, choose one TikTok account, review one MP4 and the caption, select the audience and interaction settings, and confirm consent. New Zernio connections publish videos publicly when the creator explicitly selects **Everyone (public)**. Existing Composio sandbox connections retain **Only me**. Published status is recorded only after the provider confirms publication.

### Turnstile protection for authentication email

Set `TURNSTILE_SECRET_KEY` as a sensitive environment variable on each Core
Vercel project, and `NEXT_PUBLIC_TURNSTILE_SITE_KEY` on its Web project, for
Production and Preview. Both values come from the same Cloudflare Turnstile
widget. Use Managed mode and allow `sokosumi.com` (which also covers its
subdomains, including `*.preview.sokosumi.com`). Keep pre-clearance disabled.

Both keys are optional in every environment: omitting Core's secret disables
server-side verification, and omitting Web's site key skips the widget. Core
logs a warning when its secret is missing in a deployed environment. Configure
both keys or neither: a secret without a site key rejects every protected
request. Deploy Web and Core together after configuring the keys. With its secret set, Core enforces
verification on signup, email sign-in, email address changes, password reset
requests, verification resends, and email code requests, before their email
callbacks. Existing database rate limits still
apply. OAuth and passkeys are unaffected; Resend still delivers legitimate mail.
A Cloudflare validation failure or outage blocks these protected requests.

For local development without Turnstile, omit both keys so Core skips verification
and Web skips the widget. To exercise the widget locally, use
[Cloudflare test keys](https://developers.cloudflare.com/turnstile/troubleshooting/testing/)
in the gitignored app `.env` files, never in Production or Preview. The plugin
expects the `auth` action; mocked validation tests include that action. Cloudflare
always-pass test secrets return a fixed `test` action, so they intentionally fail
this action check. Use a local widget/hostname for a full successful live test.

The failure state below was verified with Cloudflare's always-fail test keys;
no email was sent. The test-only badge does not appear with real widget keys.

![Turnstile failure state during signup](../../docs/screenshots/auth-turnstile.png)

### URLs: web app, Core, and Vercel Preview

| Variable                        | Purpose                                                                                                                                                                                                               |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WEB_APP_BASE_URL`              | Defaults to `http://localhost:3000`. Used by `getWebAppBaseUrl()` (with Vercel [related projects](https://vercel.com/docs/monorepos#related-projects) when deployed) so Core knows the browser origin for the web app |
| `VERCEL_ENV`                    | Optional. `preview` \| `production` \| `development` — set on Vercel                                                                                                                                                  |
| `VERCEL_URL`                    | Optional. Current deployment hostname/URL on Vercel (often set automatically)                                                                                                                                         |
| `VERCEL_BRANCH_URL`             | Optional. Stable branch URL on Vercel Preview                                                                                                                                                                         |
| `VERCEL_PROJECT_PRODUCTION_URL` | Optional. Vercel [system variable](https://vercel.com/docs/projects/environment-variables/system-environment-variables): production hostname for the project                                                          |

**Better Auth public base URL:** `getBetterAuthPublicBaseUrl()` (in `src/config/env.ts`) implements the same rules as `@sokosumi/utils` `resolveBetterAuthPublicBaseUrl`. When `VERCEL_ENV=preview`, Core prefers the branch URL (`VERCEL_BRANCH_URL`) over the deployment URL (`VERCEL_URL`), then `BETTER_AUTH_URL`. When only one of those is on a `*.sokosumi.com` host, that one wins. With [Preview Deployment Suffix](https://vercel.com/docs/deployments/preview-deployment-suffix) set to `preview.sokosumi.com`, those system vars already use a sokosumi host — required so Core can set session cookies with `BETTER_AUTH_COOKIE_DOMAIN=sokosumi.com`. When `VERCEL_ENV=production`, Core prefers `VERCEL_PROJECT_PRODUCTION_URL`, then `BETTER_AUTH_URL`. In other cases (including local) it uses `BETTER_AUTH_URL`.

**Web app → Core API:** configure the web app’s `CORE_APP_BASE_URL` to point at this service (e.g. `http://localhost:8787` locally).

### Optional

```bash
# Sentry
SENTRY_DSN=
SENTRY_ENVIRONMENT=   # development | staging | production

# Maintenance (HTTP 503 on all routes; read at startup)
MAINTENANCE_MODE=false

# Oldest macOS build /v1 serves (HTTP 426; unset = no minimum)
MACOS_MINIMUM_BUILD=
```

Maintenance mode is read at startup, so changing `MAINTENANCE_MODE` requires a restart/redeploy.

### Polar setup (CMO plans)

CMO sells its plans and Project top-ups through Polar ([ADR 0068](../../docs/adr/0068-cmo-sells-its-plans-through-polar.md)). The products, the access token, the webhook endpoint and the portal settings are created by hand in Polar's dashboard. An interactive script walks through them, writes `POLAR_ACCESS_TOKEN`, `POLAR_WEBHOOK_SECRET` and `POLAR_ENVIRONMENT` to `apps/core/.env` and to the Core Vercel projects, and ends by reading the catalog through Core. Run it once per Polar environment:

```bash
bash apps/core/scripts/polar-setup.sh sandbox      # local, sokosumi-core-preprod, previews of sokosumi-core-mainnet
bash apps/core/scripts/polar-setup.sh production   # sokosumi-core-mainnet Production only; writes no local file
```

## Coworker Chat And Task Gating

Coworkers expose an explicit `capabilities` array in Core. Supported values are `chat` and `tasks`.

Core applies coworker gating in this order:

1. The coworker must be active (`archivedAt = null`)
2. The coworker must be whitelisted by an admin (`isWhitelisted = true`)
3. The requested feature must be present in `capabilities`
4. Feature-specific prerequisites apply
   - `chat` also requires `baseURL`
   - `tasks` has no extra prerequisite in Core right now

An empty `capabilities` array means the coworker has no enabled features. If `isWhitelisted` is `false`, the coworker cannot be used for chat or tasks regardless of the contents of `capabilities`.

## Coworker `baseURL`

Coworkers can store an optional `baseURL` in Core (the Responses API base URL for that coworker). Chat uses the coworker's `baseURL` as the streaming endpoint; no global env base URL or service key is used.

Core always returns `baseURL` as `string | null`. When it has not been set, API responses return `null`, and coworker chat is rejected even if `capabilities` includes `chat`.

## Sentry Integration

The core service integrates Sentry for error tracking and performance monitoring.

### Configuration

Sentry is **optional** and will gracefully skip initialization if `SENTRY_DSN` is not provided. This allows local development without Sentry.

To enable Sentry:

1. Get your Sentry DSN from your Sentry project settings
2. Add to your `.env` file:

   ```bash
   SENTRY_DSN=https://your-dsn@sentry.io/project-id
   ```
3. Restart the server

### What Gets Captured

- **Errors**: All 5xx server errors are automatically captured
- **Performance**: Request traces with 0.5% sampling rate
- **Context**: Request metadata (path, method, requestId, user info)
- **Profiling**: Performance profiling with 0.5% sampling rate

### What's NOT Captured

- 4xx client errors (validation errors, not found, etc.)
- Low sampling prevents high-volume noise

### Testing Sentry Integration

To verify Sentry is working:

1. Start the server with `SENTRY_DSN` configured
2. Check logs for: `[Sentry] Initialized`
3. Trigger a test error (e.g., invalid route or server error)
4. Check your Sentry dashboard for the error event

### Sentry Dashboard

View errors and performance data in your Sentry project dashboard.

## API Documentation

Interactive API documentation is available via Swagger UI:

- **Local**: `http://localhost:8787/doc`
- **OpenAPI Spec**: `http://localhost:8787/openapi.json`

## Architecture

### Directory Structure

```
src/
├── helpers/          # Helper functions and utilities
│   ├── error.ts           # Error response helpers
│   ├── error-handler.ts   # Global error handler
│   ├── response.ts        # Success response helpers
│   ├── credits.ts         # Credit conversion utilities
│   ├── datetime.ts        # Date/time schema utilities
│   └── openapi.ts         # OpenAPI helper utilities
├── lib/              # Shared libraries and configurations
│   ├── hono.ts            # Type-safe Hono classes
│   ├── auth.ts            # Better Auth client
│   └── sentry.ts          # Sentry initialization
├── middleware/       # Request middleware
│   ├── auth.ts            # Authentication middleware
│   └── sentry.ts          # Sentry request tracing
├── routes/           # API route handlers
│   └── v1/                # API version 1
│       ├── agents/        # Agent endpoints
│       ├── jobs/          # Job endpoints
│       └── users/         # User endpoints
├── schemas/          # Zod validation schemas
│   ├── agent.schema.ts
│   ├── job.schema.ts
│   ├── file.schema.ts
│   ├── link.schema.ts
│   └── user.schema.ts
└── index.ts          # Application entry point
```

### Key Patterns

- **Authentication**: Use `OpenAPIHonoWithAuth` for protected routes
- **Database Access**: Use Prisma directly via `@sokosumi/database/client` (repositories are not used)
- **Error Handling**: Always use error helpers from `helpers/error.ts`
- **Response Format**: Use response helpers from `helpers/response.ts`
- **Validation**: Use Zod schemas from `schemas/`

See [AGENTS.md](./AGENTS.md) for detailed development guidelines.

## CORS Configuration

Browser `Origin` headers are allowed only when `resolveCorsAllowOrigin()` in `src/config/cors-allow-origin.ts` returns that origin (otherwise `Access-Control-Allow-Origin` is omitted):

| Environment                                         | Allowed origins                                                                                               |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Production / staging (`NODE_ENV` not `development`) | `https:` only, host `sokosumi.com` or `*.sokosumi.com`                                                        |
| Local development (`NODE_ENV=development`)          | Same as above, plus `http:` / `https:` with host `localhost` or `*.localhost` (any port; portless named URLs) |

Wildcard preview hosts such as `*.vercel.app` are **not** allowlisted for CORS. Use a `*.sokosumi.com` deployment or local dev.

Additional behavior:

- Credentials enabled for session cookies and Bearer tokens
- Methods and headers are configured per route group (`/auth` vs `/v1`)
- Preflight responses set `Access-Control-Max-Age` to `TIME.CORS_MAX_AGE` (see `src/config/constants.ts`; browsers may cap effective cache duration)

Better Auth’s `trustedOrigins` in Core are `https://app.sokosumi.com` and `https://preprod.sokosumi.com`, plus the web app's own URL. Vercel Preview adds `https://*.preview.sokosumi.com`; production leaves it out because previews share its `sokosumi.com` cookies. Development adds `http://localhost:*`, `https://*.localhost`, and related loopback patterns for local browsers and portless. CORS allowlisting is broader (`https://sokosumi.com` and `https://*.sokosumi.com`, in production without `*.preview.sokosumi.com`); do not widen `trustedOrigins` to match — it is a CSRF allowlist for browser auth flows, not general API access control.

## Authentication

The API supports multiple authentication methods:

- **User Bearer Tokens**:
  - Better Auth API keys
  - Better Auth OAuth access tokens
- **Coworker Bearer Tokens**:
  - Dedicated coworker API keys (`coworker_*`)
- **Session Cookies**: Better Auth session cookies (web app)

Public endpoints (no authentication required):

- `/openapi.json` - OpenAPI specification
- `/doc` - Swagger UI documentation
- `/v1/agents` - List agents

All other endpoints require authentication.

## Troubleshooting

### Sentry Not Capturing Errors

1. Verify `SENTRY_DSN` is set correctly
2. Check logs for Sentry initialization message
3. Ensure error is a 5xx error (4xx are not captured)
4. Check Sentry dashboard project settings

### Authentication Issues

1. Verify `BETTER_AUTH_SECRET` is set and `BETTER_AUTH_URL` reflects the **Core** public URL (on Vercel Preview, confirm `VERCEL_BRANCH_URL` is the sokosumi preview host — via Preview Deployment Suffix — so session cookies work)
2. Verify the web app’s `CORE_APP_BASE_URL` points at this Core deployment
3. For browser calls from the web app, confirm the page origin is allowlisted for CORS and Better Auth `trustedOrigins` (see **CORS Configuration** above)
4. Verify coworker callers use dedicated `coworker_*` API keys where applicable
5. Check that Bearer token or session cookie is valid; review auth middleware logs

### Build Errors

If you encounter build script warnings for `@sentry/profiling-node`:

```sh
pnpm approve-builds @sentry/profiling-node
```

## Deployment (Vercel)

Core’s [`vercel.json`](./vercel.json) sets:

- `installCommand` to `node ../../scripts/ci/vercel-install.mjs @sokosumi/core`, which runs `pnpm install --frozen-lockfile --filter @sokosumi/core...` from the workspace root, so only Core and its workspace deps (including `@sokosumi/database`) are installed — not the web app or unrelated packages
- `buildCommand` to `pnpm vercel-build`, which:

1. Runs `@sokosumi/database` `prisma:generate`
2. Runs `pnpm run build` (`tsup`, which inlines `@sokosumi/database` from source — see [ADR 0035](../../docs/adr/0035-database-consumed-from-source.md); other workspace packages emit `dist` via their `prepare` scripts during install)
3. Fails if the schema names or `NETWORK_PREPROD_ENABLED` could mix the Networks (`scripts/check-network-layout.mts`), before any migration runs
4. On success, runs the guarded deploy (`prisma:deploy:network`) on `DATABASE_URL_UNPOOLED`: the two Network histories, see [`packages/database/AGENTS.md`](../../packages/database/AGENTS.md#migrations)
5. On migrate failure, the build exits non-zero and Vercel does not activate the new deployment

**Order is intentional:** migrate runs only after a successful app build so a compile failure never touches the database. Schema still applies before Vercel activates the new deployment once migrate succeeds (unlike some Neon samples that migrate first).

Vercel routes `/sync/*` to the standalone `api/sync.mjs` function. Its build emits `dist-sync` and checks the runner and PDF files the function needs. The API function builds into `dist` and owns the migration step. Both functions have a 300-second timeout. The local Core server serves both sets of routes on one port.

Run the local `build` script before `start`. The `vercel-build` script emits a fetch handler for Vercel to serve.

The Hono builder reads the API timeout from its detected `index.js` entry and reads file inclusions from the compiled `dist/index.js` entry.

GitHub Actions provisions each requested PR preview and sets Git-branch-scoped pooled and unpooled Preview URLs on Core. The Neon integration continues supplying Production URLs. See the root [preview cutover](../../README.md#preview-workflow-cutover) before enabling this flow. Preview builds **require** `DATABASE_URL_UNPOOLED` for DB-mutating Prisma CLI commands (`migrate …`, `db …`) so a misconfigured Preview cannot fall back to a shared/production `DATABASE_URL`. `prisma generate` (Core `vercel-build` and turbo `prisma:generate`) does not need it.

### Neon / migrate checklist

Before relying on migrate-on-deploy (and after changing the Neon integration):

- [ ] Core Vercel project keeps the Neon integration for **Production**; **Preview** branching and credential injection are disabled in the integration
- [ ] Preview env shows a branch-specific Neon host (not the production host)
- [ ] Production and Preview expose `DATABASE_URL_UNPOOLED` at **build** time
- [ ] A Preview deploy log shows migrate against a preview-branch database, not production

## Contributing

See the root [AGENTS.md](../../AGENTS.md) for monorepo-wide guidelines.
