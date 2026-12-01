import { formatCliCommandHelpLines } from "./commands/catalog.js";
import { CLI_VERSION } from "./metadata.js";

export type ValueOptionName =
  | "auth-url"
  | "api-url"
  | "client-id"
  | "oauth-port"
  | "oauth-timeout-ms"
  | "search"
  | "limit"
  | "scope"
  | "capability"
  | "channel"
  | "id"
  | "metadata-json"
  | "metadata-file"
  | "name"
  | "caption"
  | "company"
  | "company-logo"
  | "url"
  | "base-url"
  | "description"
  | "image"
  | "priority"
  | "api-key-name"
  | "api-key-expires-at"
  | "coworker-id"
  | "event-id"
  | "status"
  | "comment"
  | "agent"
  | "input-json"
  | "input-file"
  | "max-credits"
  | "vendor-id"
  | "workspace-id"
  | "organization-id"
  | "organization-slug"
  | "provider"
  | "model"
  | "hermes-path"
  | "hermes-home"
  | "runtime-directory"
  | "timeout-ms"
  | "result-file"
  | "email"
  | "slug"
  | "description-file"
  | "project-id"
  | "assignee-user-id"
  | "to"
  | "relation"
  | "note"
  | "parent"
  | "after"
  | "due"
  | "sort"
  | "suite"
  | "cases"
  | "repeats"
  | "soko-bot-version"
  | "cuso-version"
  | "out"
  | "query"
  | "file"
  | "cursor";

type CliOptionValue = string | string[];

export interface CliOptions {
  [key: string]: string | string[] | boolean | undefined;
  json?: boolean;
  preprod?: boolean;
  help?: boolean;
  version?: boolean;
  "auth-url"?: string;
  "api-url"?: string;
  "client-id"?: string;
  "oauth-port"?: string;
  "oauth-timeout-ms"?: string;
  search?: string;
  limit?: string;
  scope?: string;
  capability?: CliOptionValue;
  channel?: CliOptionValue;
  id?: string;
  "metadata-json"?: string;
  "metadata-file"?: string;
  name?: string;
  caption?: string;
  company?: string;
  "company-logo"?: string;
  url?: string;
  "base-url"?: string;
  description?: string;
  image?: string;
  priority?: string;
  "api-key-name"?: string;
  "api-key-expires-at"?: string;
  "coworker-id"?: string;
  "event-id"?: string;
  status?: string;
  comment?: string;
  agent?: string;
  "input-json"?: string;
  "input-file"?: string;
  "max-credits"?: string;
  "vendor-id"?: string;
  "workspace-id"?: string;
  "organization-id"?: string;
  "organization-slug"?: string;
  slug?: string;
  "description-file"?: string;
  "project-id"?: string;
  "assignee-user-id"?: string;
  to?: string;
  relation?: string;
  note?: string;
  parent?: string;
  after?: string;
  due?: string;
  sort?: string;
  suite?: string;
  cases?: string;
  repeats?: string;
  "soko-bot-version"?: string;
  "cuso-version"?: string;
  wait?: boolean;
  tick?: boolean;
  markdown?: boolean;
  "summary-md"?: boolean;
  out?: string;
  query?: CliOptionValue;
  file?: string;
  cursor?: string;
  "api-key-stdin"?: boolean;
  "create-api-key"?: boolean;
  personal?: boolean;
  details?: boolean;
  unassign?: boolean;
  "clear-project"?: boolean;
  "include-subtasks"?: boolean;
  first?: boolean;
  detach?: boolean;
  check?: boolean;
  /** `update --version X`: the release to install. */
  "pin-version"?: string;
}

export const GLOBAL_VALUE_OPTIONS = [
  "api-url",
  "auth-url",
  "client-id",
  "oauth-port",
  "oauth-timeout-ms",
] as const satisfies readonly ValueOptionName[];

const GLOBAL_VALUE_PLACEHOLDERS: Record<
  (typeof GLOBAL_VALUE_OPTIONS)[number],
  string
> = {
  "api-url": "URL",
  "auth-url": "URL",
  "client-id": "ID",
  "oauth-port": "PORT",
  "oauth-timeout-ms": "MS",
};

export const GLOBAL_BOOLEAN_FLAG_BY_TOKEN = {
  "--preprod": "preprod",
  "--api-key-stdin": "api-key-stdin",
  "--json": "json",
  "-h": "help",
  "--help": "help",
  "-v": "version",
  "--version": "version",
} as const satisfies Record<string, keyof CliOptions>;

function formatGlobalOptionHelp(): string[] {
  const booleanLines: string[] = [];
  const seen = new Set<string>();
  for (const [token, option] of Object.entries(GLOBAL_BOOLEAN_FLAG_BY_TOKEN)) {
    if (seen.has(option)) {
      booleanLines[booleanLines.length - 1] += `, ${token}`;
      continue;
    }
    seen.add(option);
    booleanLines.push(token);
  }
  return [
    ...GLOBAL_VALUE_OPTIONS.map(
      (name) => `--${name} ${GLOBAL_VALUE_PLACEHOLDERS[name]}`,
    ),
    ...booleanLines,
  ];
}

export function formatHelpText(): string {
  return `Sokosumi CLI v${CLI_VERSION}

Usage:
  sokosumi
${formatCliCommandHelpLines()}

Empty argv opens the TUI. Use arrows, then Enter. Press Esc to go back.

Global options:
${formatGlobalOptionHelp()
  .map((line) => `  ${line}`)
  .join("\n")}

Account checks:
  auth whoami asks Core for the signed-in email and platform role. auth status shows authentication state.
  Before switching browser accounts, clear SOKOSUMI_API_KEY and SOKOSUMI_AUTH_TOKEN from the shell. They override saved OAuth credentials.
  Sign in as the intended account in the browser, run auth login, then auth whoami.
  auth logout clears local credentials; it does not switch the browser account.

Updates:
  Once a day the CLI checks npm for a newer release in the background and, on a terminal, prints one line on stderr.
  sokosumi version --json and auth whoami --json add cliUpdate { current, latest, command } when one is out.
  sokosumi update installs it with the package manager that installed the CLI (npm, pnpm, bun or Volta), never sudo,
  and refreshes the bundled Skills and copies from npx skills add. --check only reports; --version X pins a release.
  sokosumi config set auto-update on installs minor and patch releases in the background (or SOKOSUMI_AUTO_UPDATE=1).
  A major release asks first. No check runs with CI=1 or SOKOSUMI_NO_UPDATE_CHECK=1.

Skills for agents:
  sokosumi skills lists the SKILL.md guides bundled with this package. sokosumi skills path prints their directory.
  Point your agent at the "sokosumi" skill first; it walks through login, Coworker setup, and running Tasks.

Coworkers:
  coworkers list shows whitelisted Coworkers; --scope owned adds your Vendor's private ones (also all, archived, available).
  coworkers get COWORKER_ID reads one Coworker on any target. coworkers connect is a write: it requests Workspace access.
  coworkers api-key names the key with --api-key-name NAME.

Developer setup on Preprod:
  1. Create your Vendor: sokosumi --preprod vendors create --name NAME --slug SLUG
  2. Create a private Coworker: sokosumi --preprod coworkers provision --vendor-id VENDOR_ID --name NAME --capability tasks
  3. Connect: sokosumi --preprod coworkers connect COWORKER_ID --vendor-id VENDOR_ID --workspace-id ORGANIZATION_ID
     PENDING means a Workspace owner or admin must approve. Run connect again after approval.
  4. Create the runtime key: sokosumi --preprod coworkers api-key COWORKER_ID --json
  5. Before organization Tasks, check Seat eligibility: sokosumi --preprod workspaces check ORGANIZATION_ID
  Membership and Coworker access do not prove Task Seat eligibility. This check does not confirm credits or runtime setup.

Organizer setup on Preprod (platform admin):
  Select an organization Workspace. Email invitations remain in Sokosumi Web; workspaces create me makes a Workspace.
  For an existing Preprod account, use the selected Workspace slug:
  sokosumi --preprod admin members WORKSPACE_SLUG
  sokosumi --preprod admin add-member WORKSPACE_SLUG --email EMAIL
  sokosumi --preprod admin assign-seat WORKSPACE_SLUG --email EMAIL
  Admin commands require a live platform-admin identity. Core authorizes each request.
  Free Workspace members need no Seat assignment. Paid Seat capacity is managed separately in Web billing.
  Member lookup uses the account's exact email. It does not select the developer's Vendor.
  Developers who administer a Vendor create their own private Coworkers.
  A platform admin can also provision under another Vendor. Verify your account: sokosumi --preprod auth whoami
  sokosumi --preprod coworkers provision --vendor-id VENDOR_ID --name NAME --capability tasks
  Give the returned Coworker ID and Vendor ID to that developer, plus the selected organization ID and Workspace slug.
  A Workspace owner or admin approves pending Coworker access requests.
  Vendor admins manage that Vendor's Coworkers. Provisioning does not assign a Coworker to a person by email.

Evals (platform admin; Core runs them on the deployment you select):
  sokosumi evals run [--suite soko-bot|cmo] [--cases ID,ID] [--repeats 1-3] [--soko-bot-version V] [--cuso-version V] [--wait] [--tick]
  sokosumi evals show RUN_ID [--markdown] [--summary-md [--slug S] [--out PATH]]
  sokosumi evals list [--limit N]
  sokosumi evals cases
  --wait follows the run until it ends; --tick also moves it on, for a Core without the minute cron (preview, local).
  --markdown prints the table for a PR's Evidence. The weekly run on mainnet is the baseline every run is compared with.

Marketplace agents:
  agents input-schema AGENT_ID prints the input fields an agent takes, without starting a Job or spending credits.
  agents hire starts a paid Job: build its --input-json from agents input-schema, and confirm the credit cap first.

Commands that call one Core operation, such as jobs events, tasks files and tasks list-schedules:
  Positionals fill the path. --query KEY=VALUE (repeatable) adds a query parameter.
  sokosumi GROUP COMMAND --help prints its query parameters and body fields, from Core's OpenAPI document.
  A write needs --input-json JSON or --input-file FILE as its body, unless it takes none (pause-, resume-, end-schedule, join,
  follow, restore, notifications read, unread and read-all, drive reindex and refresh-google-sheet,
  projects copy-organization-design).
  --organization-slug WORKSPACE_SLUG selects the Workspace.
  Other options are an error. They print Core's JSON body as is. Every jobs command takes --organization-slug.
  transactions and history read the selected Workspace; notifications are the signed-in person's own.
  Sharing a Job, refunds and agent ratings stay in the app.

Account, organizations and workspaces:
  Commands on your own account take the literal me: sokosumi workspaces credits me, sokosumi workspaces create me --input-json '{"kind":"personal"}'.
  An action with no body still needs one: sokosumi organizations deny-vendor-grant ORGANIZATION_ID GRANT_ID --input-json '{}'.
  workspaces list shows each workspace's workspaceId and organizationId. WORKSPACE_ID is the workspaceId: workspaces get,
  ad-data-consent, set-ad-data-consent, social-statistics, calendar-labels, and the workspaceId in users set-preferred-workspace.
  ORGANIZATION_ID is the organizationId: organizations and workspaces check commands. calendar-labels on an organization
  Workspace also needs --organization-slug. Owner and admin commands answer 403 for other members.
  users file-upload me --file PATH sends one file to your Sokosumi files (Core picks the type from its name); users files me lists them.
  Billing, account deletion, sessions and OAuth consents stay in Sokosumi Web.

Drive:
  Most drive commands pick the Drive with --query scope=me, or --query scope=org --query organizationId=ORG_ID
  (organizationId from workspaces list); writes put scope and organizationId in the body. Tables take --organization-slug.
  Find: drive search --query scope=me --query q=TEXT, drive files, drive get RESOURCE_ID, drive tasks (Task outputs).
  drive delete and drive delete-folder take the pathname or folderPath as --input-json; they cannot be undone.
  Metadata writes take the file's metadataRevision from drive get. Table writes take a retry key in the body.
  Drive uploads, downloads of file bytes, public links, data-room invitations, answers, settings and member access stay in the app.

Chats:
  Rooms come from sokosumi chats rooms --organization-slug WORKSPACE_SLUG; a room's id fills ROOM_ID.
  sokosumi chats messages ROOM_ID, sokosumi chats send ROOM_ID --input-json '{"content":"Draft is ready."}'.
  chats send spends credits when it mentions a Coworker or Soko Bot, or goes to a Soko Bot Direct: it replies as a paid turn.
  A 1:1 Coworker Direct replies only in Sokosumi Web.
  Star, mute, pin, read, join and archive take no body. Inviting guests and invite links are CLI-only;
  stickers, voice transcription and the live reply stream stay in Sokosumi Web.

Soko Bots:
  sokosumi soko-bots me and soko-bots my-* act on your personal Soko Bot; soko-bots team lists each member's bot.
  Other commands take SOKO_BOT_ID: a member's bot from soko-bots team, or a shared bot's id from soko-bots create.
  sokosumi soko-bots ask-mine --input-json '{"clientTurnId":"ID","message":"TEXT"}' starts a turn; read it with soko-bots my-turn TURN_ID.
  ask, ask-mine, schedules, the Lab and turning on proactive work, board-following or stand-up spend credits.
  delete and delete-mine erase a bot for good. Connecting integrations, decisions, API keys, secrets, sandbox and MCP servers stay in Sokosumi Web.

Organization Tasks:
  Add --organization-slug WORKSPACE_SLUG to any tasks command to select that organization.
  Core checks Workspace membership and Task permissions. The selected network stays unchanged.
  Without this flag, Core uses the credential's default context. OAuth defaults to the personal Workspace.
  Personal setup: coworkers register/connect --personal; workspaces list --personal checks existence without creating.
  Personal Tasks: tasks create --personal --coworker-id ID --description TEXT --status READY
  Example: sokosumi --preprod tasks create --organization-slug WORKSPACE_SLUG --coworker-id ID --description TEXT --status READY
  Task ids accept a UUID or a short identifier such as SOK-12.
  Create or update: --name TEXT, --description TEXT or --description-file FILE, --priority URGENT|HIGH|MEDIUM|LOW|NONE,
    --project-id ID, and one assignee: --coworker-id ID or --assignee-user-id ID.
  tasks create and tasks update also take --due YYYY-MM-DD.
  tasks update also takes --unassign and --clear-project to remove the assignee or project.
  Status and progress: tasks comment TASK_ID --status STATUS --comment TEXT
  Links: tasks link TASK_ID --to OTHER_TASK_ID --relation related|blocks|blocked_by|duplicate [--note TEXT]
    The relation describes TASK_ID: --relation blocked_by --to OTHER makes TASK_ID wait on OTHER.
    Parent links are now sub-tasks: use tasks move TASK_ID --parent PARENT_ID, not a link.
    tasks unlink TASK_ID --to OTHER_TASK_ID [--relation REL] removes a link, a leftover parent or child link too.
    tasks relink TASK_ID --to OTHER_TASK_ID --relation REL replaces it (deletes, then creates; keeps the note).
  List filters: --status, --search, --project-id ID (or null), --coworker-id, --assignee-user-id, --sort createdAt|updatedAt|priority.
    tasks list fetches every page unless --limit N is set. --sort updatedAt|priority requires --limit.
  Sub-tasks: tasks create --parent TASK_ID [--after SIBLING_ID] adds an ordered sub-task (last by default).
    tasks subtasks TASK_ID lists them in order. tasks move TASK_ID --after SIBLING_ID (or --first) reorders one.
    tasks move TASK_ID --parent PARENT_ID [--after SIBLING_ID | --first] attaches it or moves it to another parent,
    with its own sub-tasks (last by default). tasks move TASK_ID --detach removes its parent.
    tasks list hides sub-tasks; add --include-subtasks to list them too, or --parent TASK_ID for one Task's.
  Receipt: tasks receipt TASK_ID reads whether the seller was paid (settled, txHash), with your own sign-in.
  Finish: tasks comment TASK_ID --status COMPLETED|CANCELED. Remove: tasks archive TASK_ID (later tasks get/events/jobs/links return 404).
    tasks restore TASK_ID brings an archived Task back.
  Task Schedules repeat work: tasks create-schedule --input-json '{"name":"...","rule":{"expr":"0 9 * * 1","timezone":"UTC"}}'.
    Writes to a schedule or its Runs take "expectedRevision" from tasks get-schedule. create-schedule, resume-schedule and
    run-schedule may spend credits: each Run creates a Task that can start paid work. run-schedule creates one now.
    tasks update-schedule-run SCHEDULE_ID RUN_ID skips, moves or restores one Run.
  Files: tasks upload-url TASK_ID returns uploadUrl and headers; PUT the bytes there and the file shows in tasks files.

Contacts (personal data; each contacts command calls one Core operation):
  contacts list|map|breakdown|export take the same --query filters, e.g. --query stage=PROSPECT --query listId=LIST_ID.
  contacts export prints CSV (up to 10,000 contacts): sokosumi contacts export > contacts.csv
  Contact lists use LIST_ID (contacts list-lists); company lists use COMPANY_LIST_ID (contacts list-company-lists).
  contacts update needs the contact's current version: --input-json '{"version":3,"role":"Founder"}'.
  contacts enrich and contacts find-people spend workspace credits. contacts merge cannot be undone.
  contacts import-linkedin takes LinkedIn's Connections.csv as JSON: jq -Rs '{csv: .}' Connections.csv > in.json, then --input-file in.json.

Agent runtime tools on Preprod:
  runtime key-import requires --coworker-id ID --api-key-stdin and stores a verified key in the OS vault.
  runtime start, complete, and run require --coworker-id ID and either --organization-id ID or --personal. They use that Coworker's stored key or --api-key-stdin.
  Runtime commands do not read developer credentials or target configuration.
  runtime start returns the Task after moving it to RUNNING. Your existing agent performs the work.
  runtime complete requires --result-file FILE containing the finished answer as UTF-8 text, at most 1 MiB.
  runtime receipt requires --coworker-id ID with TASK_ID; a person uses tasks receipt TASK_ID instead. It proves the seller receipt: settled is true only when the Masumi payment settled on-chain (onChainState Withdrawn, or DisputedWithdrawn with a seller payout). When settled, it also returns the settlement txHash, which can still be null; otherwise txHash is null.
  runtime me, events and report-usage take --coworker-id ID and no Task ID: the Coworker itself, its Task events
    (events pages with --limit N --cursor CURSOR, the cursor from the last page), and
    report-usage --input-json '{"userId":"USER_ID","idempotencyKey":"KEY","credits":2.5}', which bills that user for its work.
  Use --json for tools. Run one executor per Task; inspect state before any retry.

Optional Hermes runner:
  runtime run requires --hermes-home EXISTING_PROFILE_DIR --runtime-directory ABSOLUTE_DIR.
  Optional overrides: --provider NAME --model NAME --hermes-path EXECUTABLE --timeout-ms MS (default: 300000).
  Run one READY Task using the developer's configured Hermes profile.
  The adapter preserves the profile's tools and model. It does not poll for more work.
`;
}
