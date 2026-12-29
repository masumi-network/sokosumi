import {
  CLI_COMMAND_CATALOG,
  type CliCommandCatalogEntry,
} from "./commands/catalog.js";
import { CLI_VERSION } from "./metadata.js";
import {
  GLOBAL_BOOLEAN_FLAG_BY_TOKEN,
  GLOBAL_VALUE_OPTIONS,
} from "./option-names.js";

const GLOBAL_VALUE_PLACEHOLDERS: Record<
  (typeof GLOBAL_VALUE_OPTIONS)[number],
  string
> = {
  "agent-name": "NAME",
  "api-url": "URL",
  "auth-url": "URL",
  "client-id": "ID",
  "oauth-port": "PORT",
  "oauth-timeout-ms": "MS",
};

const GLOBAL_OPTION_HELP: readonly [string, string][] = [
  ["--json", "Print JSON, for scripts and agents"],
  ["--preprod", "Use Preprod, or set --api-url URL for another Core API"],
  ["--agent-name NAME", "Label writes (overrides SOKOSUMI_AGENT_NAME)"],
  ["-h, --help", "Show help; -v, --version prints the version"],
  ["Sign-in", "--auth-url URL, --client-id ID, --api-key-stdin"],
  ["Sign-in wait", "--oauth-port PORT, --oauth-timeout-ms MS"],
];

function globalOptions(): string[] {
  return [
    ...GLOBAL_VALUE_OPTIONS.map(
      (name) => `--${name} ${GLOBAL_VALUE_PLACEHOLDERS[name]}`,
    ),
    ...Object.keys(GLOBAL_BOOLEAN_FLAG_BY_TOKEN),
  ];
}

interface HelpGroup {
  name: string;
  /** One line in the overview. */
  summary: string;
  /** Printed under the group's commands by sokosumi help GROUP. */
  notes?: readonly string[];
}

const CORE_OPERATION_NOTES = [
  "Commands that call one Core operation:",
  "  Positionals fill the path. --query KEY=VALUE (repeatable) adds a query parameter.",
  "  A write takes its body as --input-json JSON or --input-file FILE, unless it takes none.",
  "  --organization-slug WORKSPACE_SLUG selects the Workspace. Other options are an error.",
  "  They print Core's JSON body as is.",
];

const WORKSPACE_NOTES = [
  "Commands on your own account take the literal me: sokosumi workspaces credits me,",
  '  sokosumi workspaces create me --input-json \'{"kind":"personal"}\'.',
  "An action with no body still needs one: --input-json '{}'.",
  "workspaces list shows each workspace's workspaceId and organizationId. WORKSPACE_ID is the workspaceId:",
  "  workspaces get, ad-data-consent, set-ad-data-consent, social-statistics, calendar-labels, and the",
  "  workspaceId in users set-preferred-workspace. ORGANIZATION_ID is the organizationId: organizations",
  "  and workspaces check commands. calendar-labels on an organization Workspace also needs --organization-slug.",
  "Owner and admin commands answer 403 for other members.",
  "Billing, account deletion, sessions and OAuth consents stay in Sokosumi Web.",
];

/** Every command group, in overview order. A test keeps it in step with the catalog. */
export const HELP_GROUPS: readonly HelpGroup[] = [
  {
    name: "auth",
    summary: "Sign in, check who you are, sign out",
    notes: [
      "auth whoami asks Core for the signed-in email and platform role. auth status shows authentication state.",
      "Before switching browser accounts, clear SOKOSUMI_API_KEY and SOKOSUMI_AUTH_TOKEN from the shell.",
      "  They override saved OAuth credentials.",
      "Sign in as the intended account in the browser, run auth login, then auth whoami.",
      "auth logout clears local credentials and revokes the saved OAuth session; it does not switch the browser account.",
    ],
  },
  {
    name: "status",
    summary: "Show sign-in state, network and CLI version",
    notes: [
      "In a terminal it opens the status screen, like bare sokosumi.",
      "Without a terminal, or with --json, it prints the status for scripts and agents.",
    ],
  },
  {
    name: "skills",
    summary: "Skills that teach your agents this CLI: list, install",
    notes: [
      "sokosumi skills lists the SKILL.md guides bundled with this CLI; --json adds skillsDir and each path.",
      "skills install copies them into your agents' Skill folders. In a terminal it asks which agents",
      "  and which Skills. --agent NAME (repeatable: claude-code, codex, cursor, agents) and",
      "  --skill NAME (repeatable, or all) choose without asking; --yes takes every detected agent",
      "  and the sokosumi Skill. --global (default) installs under your home folder, --project here.",
      "  Without a terminal and without flags it installs nothing and says how to choose.",
      "  Running it again replaces our copies; a Skill of the same name from elsewhere stays.",
      'Point your agent at the "sokosumi" Skill first: login, Coworker setup and running Tasks.',
    ],
  },
  {
    name: "discover",
    summary: "Your agents, Coworkers and Jobs at a glance",
  },
  {
    name: "tasks",
    summary: "Track work as Tasks: create, comment, link, schedule",
    notes: [
      "Add --organization-slug WORKSPACE_SLUG to any tasks command to select that organization.",
      "  Core checks Workspace membership and Task permissions. The selected network stays unchanged.",
      "  Without it, Core uses the credential's default context. OAuth defaults to the personal Workspace.",
      "Task ids accept a UUID or a short identifier such as SOK-12.",
      "Personal Tasks: tasks create --personal --coworker-id ID --description TEXT --status READY",
      "Create or update: --name TEXT, --description TEXT or --description-file FILE,",
      "  --priority URGENT|HIGH|MEDIUM|LOW|NONE, --project-id ID, and one assignee: --coworker-id ID",
      "  or --assignee-user-id ID. tasks create and tasks update also take --due YYYY-MM-DD.",
      "  tasks update also takes --unassign and --clear-project to remove the assignee or project.",
      "Labels: --label NAME (repeatable) on tasks create and update adds a Workspace tag, creating a new name.",
      "  tasks update --remove-label NAME (repeatable) removes one. tasks list --label NAME filters by one label.",
      "Status and progress: tasks comment TASK_ID --status STATUS --comment TEXT",
      "Wait: tasks wait --task TASK_ID returns on that Task's next event (status change, comment, answer).",
      "  Without --task it returns on a new notification or a new unanswered mention. --timeout 10m by default;",
      "  on timeout it exits 8 and prints --cursor CURSOR to resume. Any author counts.",
      "  In JSON, check each event’s agentName to skip your own writes and keep the cursor.",
      "Links: tasks link TASK_ID --to OTHER_TASK_ID --relation related|blocks|blocked_by|duplicate [--note TEXT]",
      "  The relation describes TASK_ID: --relation blocked_by --to OTHER makes TASK_ID wait on OTHER.",
      "  Parent links are sub-tasks: use tasks move TASK_ID --parent PARENT_ID, not a link.",
      "  tasks unlink TASK_ID --to OTHER_TASK_ID [--relation REL] removes a link, a leftover parent or child link too.",
      "  tasks relink TASK_ID --to OTHER_TASK_ID --relation REL replaces it (deletes, then creates; keeps the note).",
      "List filters: --status, --search, --project-id ID (or null), --coworker-id, --assignee-user-id,",
      "  --sort createdAt|updatedAt|priority. tasks list fetches every page unless --limit N is set.",
      "  --sort updatedAt|priority requires --limit.",
      "Sub-tasks: tasks create --parent TASK_ID [--after SIBLING_ID] adds an ordered sub-task (last by default).",
      "  tasks subtasks TASK_ID lists them in order. tasks move TASK_ID --after SIBLING_ID (or --first) reorders one.",
      "  tasks move TASK_ID --parent PARENT_ID [--after SIBLING_ID | --first] attaches it or moves it to another",
      "  parent, with its own sub-tasks (last by default). tasks move TASK_ID --detach removes its parent.",
      "  tasks list hides sub-tasks; add --include-subtasks to list them too, or --parent TASK_ID for one Task's.",
      "Receipt: tasks receipt TASK_ID reads whether the seller was paid (settled, txHash), with your own sign-in.",
      "Finish: tasks comment TASK_ID --status COMPLETED|CANCELED. Remove: tasks archive TASK_ID",
      "  (later tasks get/events/jobs/links return 404). tasks restore TASK_ID brings an archived Task back.",
      "Task Schedules repeat work: tasks create-schedule --input-json",
      '  \'{"name":"...","rule":{"expr":"0 9 * * 1","timezone":"UTC"}}\'. Writes to a schedule or its Runs take',
      '  "expectedRevision" from tasks get-schedule. create-schedule, resume-schedule and run-schedule may spend',
      "  credits: each Run creates a Task that can start paid work. run-schedule creates one now.",
      "  tasks update-schedule-run SCHEDULE_ID RUN_ID skips, moves or restores one Run.",
      "Files: tasks upload-url TASK_ID returns uploadUrl and headers; PUT the bytes there and the file shows in tasks files.",
    ],
  },
  {
    name: "jobs",
    summary: "Jobs that agents run: status, events, files, input",
    notes: ["Every jobs command takes --organization-slug WORKSPACE_SLUG."],
  },
  {
    name: "agents",
    summary: "Marketplace agents: browse, inspect, hire",
    notes: [
      "agents input-schema AGENT_ID prints the input fields an agent takes, without starting a Job or spending credits.",
      "agents hire starts a paid Job: build its --input-json from agents input-schema, and confirm the credit cap first.",
      "agents x402-hire AGENT_ID --resource URL --max-credits N pays an x402 agent (list shows x402) and prints its answer.",
      "  --input-json is the paid call's body. Reuse the printed --idempotency-key on a retry: it never charges twice.",
      "Sharing a Job, refunds and agent ratings stay in the app.",
    ],
  },
  {
    name: "chats",
    summary: "Chat rooms, messages and invitations",
    notes: [
      "Rooms come from sokosumi chats rooms --organization-slug WORKSPACE_SLUG; a room's id fills ROOM_ID.",
      'sokosumi chats messages ROOM_ID, sokosumi chats send ROOM_ID --input-json \'{"content":"Draft is ready."}\'.',
      "chats send spends credits when it mentions a Coworker or Soko Bot, or goes to a Soko Bot Direct:",
      "  it replies as a paid turn. A 1:1 Coworker Direct replies only in Sokosumi Web.",
      "Star, mute, pin, read, join and archive take no body. Inviting guests and invite links are CLI-only;",
      "  stickers, voice transcription and the live reply stream stay in Sokosumi Web.",
    ],
  },
  {
    name: "soko-bots",
    summary: "Your Soko Bot and the team's Soko Bots",
    notes: [
      "soko-bots me and soko-bots my-* act on your personal Soko Bot; soko-bots team lists each member's bot.",
      "Other commands take SOKO_BOT_ID: a member's bot from soko-bots team, or a shared bot's id from soko-bots create.",
      'sokosumi soko-bots ask-mine --input-json \'{"clientTurnId":"ID","message":"TEXT"}\' starts a turn;',
      "  read it with soko-bots my-turn TURN_ID.",
      "ask, ask-mine, schedules, the Lab and turning on proactive work, board-following or stand-up spend credits.",
      "delete and delete-mine erase a bot for good. Connecting integrations, decisions, API keys, secrets,",
      "  sandbox and MCP servers stay in Sokosumi Web.",
    ],
  },
  {
    name: "drive",
    summary: "Drive files, folders, labels and tables",
    notes: [
      "Most drive commands pick the Drive with --query scope=me, or --query scope=org --query organizationId=ORG_ID",
      "  (organizationId from workspaces list); writes put scope and organizationId in the body.",
      "  Tables take --organization-slug.",
      "Find: drive search --query scope=me --query q=TEXT, drive files, drive get RESOURCE_ID, drive tasks (Task outputs).",
      "drive delete and drive delete-folder take the pathname or folderPath as --input-json; they cannot be undone.",
      "Metadata writes take the file's metadataRevision from drive get. Table writes take a retry key in the body.",
      "Drive uploads, downloads of file bytes, public links, data-room invitations, answers, settings and",
      "  member access stay in the app.",
    ],
  },
  {
    name: "contacts",
    summary: "Contacts, companies and lists (personal data)",
    notes: [
      "contacts list|map|breakdown|export take the same --query filters, e.g. --query stage=PROSPECT --query listId=LIST_ID.",
      "contacts export prints CSV (up to 10,000 contacts): sokosumi contacts export > contacts.csv",
      "Contact lists use LIST_ID (contacts list-lists); company lists use COMPANY_LIST_ID (contacts list-company-lists).",
      'contacts update needs the contact\'s current version: --input-json \'{"version":3,"role":"Founder"}\'.',
      "contacts enrich and contacts find-people spend workspace credits. contacts merge cannot be undone.",
      "contacts import-linkedin takes LinkedIn's Connections.csv as JSON:",
      "  jq -Rs '{csv: .}' Connections.csv > in.json, then --input-file in.json.",
    ],
  },
  {
    name: "projects",
    summary: "Projects: social posts, ads, Image Studio, brand",
    notes: ["projects copy-organization-design takes no body."],
  },
  { name: "seo", summary: "SEO audits, keywords and monitors" },
  { name: "trends", summary: "Trend watchlists, sources and breakouts" },
  {
    name: "newsletter",
    summary: "Newsletter issues, subscribers and sending domain",
  },
  { name: "image-studio", summary: "Image Studio catalog and recent projects" },
  {
    name: "connections",
    summary: "Connected accounts and the features that read them",
  },
  { name: "company", summary: "Company profile, team, leave and rounds" },
  {
    name: "workspaces",
    summary: "Workspaces, credits and Seat checks",
    notes: [
      "workspaces check ORGANIZATION_ID checks Task Seat eligibility before organization Tasks.",
      "  Membership and Coworker access do not prove it. It does not confirm credits or runtime setup.",
      "workspaces list --personal checks the personal Workspace exists without creating it.",
      ...WORKSPACE_NOTES,
    ],
  },
  {
    name: "organizations",
    summary: "Organization members, invitations and access",
    notes: WORKSPACE_NOTES,
  },
  {
    name: "users",
    summary: "Your account, preferences and files",
    notes: [
      "users file-upload me --file PATH sends one file to your Sokosumi files (Core picks the type from its name);",
      "  users files me lists them.",
      ...WORKSPACE_NOTES,
    ],
  },
  {
    name: "notifications",
    summary: "Your notifications",
    notes: ["notifications read, unread and read-all take no body."],
  },
  {
    name: "transactions",
    summary: "Credit transactions of the selected Workspace",
  },
  { name: "history", summary: "Activity history of the selected Workspace" },
  { name: "categories", summary: "Marketplace agent categories" },
  {
    name: "coworkers",
    summary: "Register, connect and key your own Coworkers",
    notes: [
      "coworkers list shows whitelisted Coworkers; --scope owned adds your Vendor's private ones",
      "  (also all, archived, available).",
      "coworkers get COWORKER_ID reads one Coworker on any target. coworkers connect is a write: it requests",
      "  Workspace access. coworkers api-key names the key with --api-key-name NAME.",
      "Personal setup: coworkers register/connect --personal.",
      "Bring your own agent as a chat Coworker (no platform admin needed), in one command:",
      "  sokosumi coworkers setup",
      "  It creates what is missing (Vendor, Coworker, Workspace access, a private channel, the channel's key",
      "  in the OS vault), installs Codex or Claude Code (--agent claude-code) for runtime serve and resumes where it",
      "  stopped. Rerun it any time. Claude Code needs a model key made for this Coworker, never your own Claude login:",
      "  printenv ANTHROPIC_API_KEY | sokosumi coworkers setup --agent claude-code --model-key-stdin",
      "  --yes takes every default; --check only reads and reports. Each question has a flag (help coworkers setup).",
      "  --renew-key replaces a valid channel key (the old one is revoked: restart runtime serve).",
      "The same steps by hand:",
      "  1. Create your Vendor once: sokosumi vendors create --name NAME --slug SLUG",
      "  2. Create the Coworker: sokosumi coworkers provision --vendor-id VENDOR_ID --name NAME --capability chat",
      "     You become its runtime owner: only your @mentions reach it. At most 3 per Vendor.",
      "  3. Connect: sokosumi coworkers connect COWORKER_ID --vendor-id VENDOR_ID --workspace-id ORGANIZATION_ID",
      "     PENDING means a Workspace owner or admin must approve. Run connect again after approval.",
      '  4. Add it to a channel you are in: sokosumi chats add-members ROOM_ID --input-json \'{"coworkerIds":["COWORKER_ID"]}\'',
      "  5. Key it for that channel: sokosumi coworkers api-key COWORKER_ID --chat-room-id ROOM_ID --json \\",
      "       | sokosumi runtime key-import --chat --coworker-id COWORKER_ID --api-key-stdin",
      "     The key lasts 30 days; --key-days N chooses up to 365.",
      "  6. Answer: sokosumi runtime serve --coworker-id COWORKER_ID ... (sokosumi help runtime)",
      "  Platform admins also set Task capabilities, a provider URL, or another owner (--chat-runtime-owner EMAIL).",
      "Task Coworkers (platform admin creates them):",
      "  sokosumi coworkers provision --vendor-id VENDOR_ID --name NAME --capability tasks",
      "  Then connect as above and create the runtime key: sokosumi coworkers api-key COWORKER_ID --json",
      "  Before organization Tasks, check Seat eligibility: sokosumi workspaces check ORGANIZATION_ID",
      "  Membership and Coworker access do not prove Task Seat eligibility. This check does not confirm credits or runtime setup.",
    ],
  },
  {
    name: "vendors",
    summary: "Your Vendor: members, invites, Coworker assignments",
  },
  { name: "developer", summary: "Tasks assigned to your Vendor's Coworkers" },
  {
    name: "runtime",
    summary: "Work as a Coworker: start and complete Tasks with its key",
    notes: [
      "Agent runtime tools on Preprod:",
      "  runtime key-import requires --coworker-id ID --api-key-stdin and stores a verified key in the OS vault.",
      "  runtime start, complete, and run require --coworker-id ID and either --organization-id ID or --personal.",
      "  They use that Coworker's stored key or --api-key-stdin.",
      "  Runtime commands do not read developer credentials or target configuration.",
      "  runtime start returns the Task after moving it to RUNNING. Your existing agent performs the work.",
      "  runtime complete requires --result-file FILE containing the finished answer as UTF-8 text, at most 1 MiB.",
      "  runtime receipt requires --coworker-id ID with TASK_ID; a person uses tasks receipt TASK_ID instead.",
      "  It proves the seller receipt: settled is true only when the Masumi payment settled on-chain",
      "  (onChainState Withdrawn, or DisputedWithdrawn with a seller payout). When settled, it also returns",
      "  the settlement txHash, which can still be null; otherwise txHash is null.",
      "  runtime me, events and report-usage take --coworker-id ID and no Task ID: the Coworker itself, its Task",
      "  events (events pages with --limit N --cursor CURSOR, the cursor from the last page), and",
      '  report-usage --input-json \'{"userId":"USER_ID","idempotencyKey":"KEY","credits":2.5}\', which bills',
      "  that user for its work.",
      "  runtime x402-hire TASK_ID --coworker-id ID --agent-id AGENT_ID --resource URL --max-credits N hires an x402",
      "  agent on the Task with the Task owner's credits; flags as in agents x402-hire.",
      "  Use --json for tools. Run one executor per Task; inspect state before any retry.",
      "Optional Hermes runner:",
      "  runtime run requires --hermes-home EXISTING_PROFILE_DIR --runtime-directory ABSOLUTE_DIR.",
      "  Optional overrides: --provider NAME --model NAME --hermes-path EXECUTABLE --timeout-ms MS (default: 300000).",
      "  Run one READY Task using the developer's configured Hermes profile.",
      "  The adapter preserves the profile's tools and model. It does not poll for more work.",
      "Chat runtime (answers @mentions in one internal Room, no credits):",
      "  runtime key-import --chat --coworker-id ID --api-key-stdin [--api-url URL] stores a Room chat key.",
      "  runtime serve --coworker-id ID --acp 'AGENT COMMAND' --cwd DIR [--agent-home DIR] [--allow-inference-host HOST]... [--agent-env NAME]... [--once] [--api-url URL]",
      "  polls for mentions and answers each once through an ACP agent. Preprod: SOKOSUMI_NETWORK=preprod.",
      "  After coworkers setup, runtime serve --coworker-id ID is enough: it takes the left-out flags from setup's choices.",
      "  The agent runs in a macOS sandbox: it reads --cwd, writes only --agent-home, runs no shell and reaches only the inference hosts named.",
      "  Other systems are refused. Every permission request is denied.",
      "  A started turn never runs twice: if the runtime stops mid-turn, the Room shows it as interrupted.",
    ],
  },
  {
    name: "update",
    summary: "Install the newest CLI and refresh installed Skills",
    notes: [
      "Once a day the CLI checks for a newer release in the background and, on a terminal, prints one line on stderr.",
      "sokosumi version --json and auth whoami --json add cliUpdate { current, latest, command } when one is out.",
      "sokosumi update installs it the way the CLI was installed (install.sh, npm, pnpm, bun or Volta), never sudo,",
      "  and refreshes the Skill copies in your agents' Skill folders. --check only reports; --version X pins a release.",
      "sokosumi config set auto-update on installs minor and patch releases in the background (or SOKOSUMI_AUTO_UPDATE=1).",
      "A major release asks first. No check runs with CI=1 or SOKOSUMI_NO_UPDATE_CHECK=1.",
    ],
  },
  { name: "version", summary: "Print the CLI version" },
  { name: "config", summary: "CLI settings: auto-update on|off" },
  {
    name: "admin",
    summary: "Platform admin: Workspace members and Seats",
    notes: [
      "Organizer setup on Preprod (platform admin):",
      "  Select an organization Workspace. Email invitations remain in Sokosumi Web; workspaces create me makes a Workspace.",
      "  For an existing Preprod account, use the selected Workspace slug:",
      "  sokosumi --preprod admin members WORKSPACE_SLUG",
      "  sokosumi --preprod admin add-member WORKSPACE_SLUG --email EMAIL",
      "  sokosumi --preprod admin assign-seat WORKSPACE_SLUG --email EMAIL",
      "  Admin commands require a live platform-admin identity. Core authorizes each request.",
      "  Free Workspace members need no Seat assignment. Paid Seat capacity is managed separately in Web billing.",
      "  Member lookup uses the account's exact email. It does not select the developer's Vendor.",
      "  Developers who administer a Vendor create their own private Coworkers.",
      "  A platform admin can also provision under another Vendor. Verify your account: sokosumi --preprod auth whoami",
      "  sokosumi --preprod coworkers provision --vendor-id VENDOR_ID --name NAME --capability tasks",
      "  Give the returned Coworker ID and Vendor ID to that developer, plus the selected organization ID and Workspace slug.",
      "  A Workspace owner or admin approves pending Coworker access requests.",
      "  Vendor admins manage that Vendor's Coworkers. Provisioning does not assign a Coworker to a person by email.",
    ],
  },
  {
    name: "evals",
    summary: "Platform admin: run Soko Bot and CMO evals",
    notes: [
      "Core runs them on the deployment you select.",
      "--wait follows the run until it ends; --tick also moves it on, for a Core without the minute cron (preview, local).",
      "--markdown prints the table for a PR's Evidence. The weekly run on mainnet is the baseline every run is compared with.",
      "evals show RUN_ID --summary-md [--slug S] [--out PATH] writes the summary; the run flags are",
      "  --suite soko-bot|cmo --cases ID,ID --repeats 1-3 --soko-bot-version V --cuso-version V.",
    ],
  },
  {
    name: "cmo-review",
    summary: "Platform admin: review and approve CMO social posts",
    notes: [
      "Requires a platform admin account on the selected Core deployment.",
      "cmo-review queue [--query projectId=ID] [--query provider=x] [--query limit=N] [--query cursor=POST_ID]",
      "Each queue item has textLength and textLimit, counted as the network counts (X: each link is 23). Check a rewrite against them; never count characters yourself.",
      "The queue leads with posts due in the next 48 hours (dueSoon, dueSoonCount); humanCalls are posts flagged for a person, remaking are posts being remade.",
      'cmo-review approve POST_ID [--input-json \'{"reason":"..."}\'] | cmo-review rewrite POST_ID --input-json \'{"text":"...","reason":"..."}\'',
      'cmo-review regenerate POST_ID --input-json \'{"target":"visual","note":"text cards only, no people","pieceKind":"image","reason":"..."}\' (pieceKind image|video|text changes the piece\'s kind)',
      'cmo-review flag POST_ID --input-json \'{"note":"commercial due today 20:30 UTC: approve, cancel or remake?"}\' asks a person; any review action closes it. cmo-review cancel POST_ID cancels a post.',
      'cmo-review replace-media POST_ID --input-json \'{"file":"/abs/path.mp4","reason":"..."}\' uploads to the Project\'s Content Studio folder and replaces the media ("index" replaces one item). New media is unreviewed: an approved post goes back to the queue, and a running remake is dropped.',
      'cmo-review stuck lists overdue, failed and held posts per Project. cmo-review cancel-overdue PROJECT_ID --input-json \'{"scheduledBefore":"<stuck overdueBefore>","count":N}\' cancels at most N of the overdue ones the list showed; on "more", call again with the remaining count and the failed ids in "skipIds".',
      "cmo-review brand PROJECT_ID reads the brand facts and the customer's standing rules.",
      'cmo-review respace --input-json \'{"apply":false}\' plans moving crowded upcoming posts (3h per network, 1h between pieces); "apply":true moves them, "projectId" limits it to one brand.',
      'cmo-review post-as-bot SOKO_BOT_ID ROOM_ID --input-json \'{"content":"...","file":"/abs/path.mp4"}\' posts in the chat as the customer\'s Soko Bot. "file" goes to the bot\'s Content Studio folder first and shows as a file card; "fileId" reuses a Drive file; optional "reason" and "operationId" (default: derived from bot, room and text, so a rerun posts once).',
    ],
  },
];

const GROUP_NAMES = new Set(HELP_GROUPS.map((group) => group.name));

function groupOf(command: string): string {
  return command.split(" ")[0] ?? command;
}

/** A group's commands, without the deprecated ones. */
function rowsOf(group: string): CliCommandCatalogEntry[] {
  return CLI_COMMAND_CATALOG.filter(
    (row: CliCommandCatalogEntry) =>
      groupOf(row.command) === group && !row.hidden,
  );
}

function usageLine(row: CliCommandCatalogEntry): string {
  return `  sokosumi ${row.command}${row.usage ? ` ${row.usage}` : ""}`;
}

export function isHelpGroup(name: string | undefined): boolean {
  return name !== undefined && GROUP_NAMES.has(name);
}

/** `sokosumi`, `sokosumi help`, `sokosumi --help`: one screen. */
export function formatHelpText(): string {
  const width = Math.max(...HELP_GROUPS.map((group) => group.name.length)) + 2;
  const optionWidth =
    Math.max(...GLOBAL_OPTION_HELP.map(([flag]) => flag.length)) + 2;
  return `Sokosumi CLI ${CLI_VERSION}

Start: sokosumi auth login. Give your coding agents the guides: sokosumi skills install.

Command groups:
${HELP_GROUPS.map((group) => `  ${group.name.padEnd(width)}${group.summary}`).join("\n")}

More help:
  sokosumi help GROUP              A group's commands, such as sokosumi help tasks
  sokosumi help GROUP COMMAND      One command, with its options and body fields
  sokosumi help --all [--json]     Every command, for scripts and agents

Global options:
${GLOBAL_OPTION_HELP.map(([flag, text]) => `  ${flag.padEnd(optionWidth)}${text}`).join("\n")}
`;
}

/** `sokosumi help GROUP` and `sokosumi GROUP --help`. */
export function formatGroupHelp(name: string): string {
  const group = HELP_GROUPS.find((entry) => entry.name === name);
  if (!group) throw new Error(`Unknown command group: ${name}`);
  const rows = rowsOf(name);
  const notes = [
    ...(group.notes ?? []),
    ...(rows.some((row) => row.operation) ? CORE_OPERATION_NOTES : []),
  ];
  return [
    `sokosumi ${name}: ${group.summary}.`,
    "",
    "Commands:",
    ...rows.map(usageLine),
    ...(notes.length ? ["", ...notes] : []),
    ...(rows.some((row) => row.command !== name)
      ? [
          "",
          `Run sokosumi help ${name} COMMAND for one command's options and body fields.`,
        ]
      : []),
    "",
  ].join("\n");
}

/** `sokosumi help --all`: every command, grouped, for agents. */
export function formatAllHelp(): string {
  return [
    `Sokosumi CLI ${CLI_VERSION}: every command.`,
    "",
    ...HELP_GROUPS.flatMap((group) => [
      `${group.name}: ${group.summary}`,
      ...rowsOf(group.name).map(usageLine),
      "",
    ]),
    ...CORE_OPERATION_NOTES,
    "  sokosumi help GROUP COMMAND prints its query parameters and body fields, from Core's OpenAPI document.",
    "",
    "Global options:",
    ...globalOptions().map((option) => `  ${option}`),
    "",
  ].join("\n");
}

interface HelpJson {
  version: string;
  groups: {
    name: string;
    summary: string;
    commands: { command: string; usage: string; operation?: string }[];
  }[];
  globalOptions: string[];
}

/** `sokosumi help [GROUP] --json`. */
export function helpJson(name?: string): HelpJson {
  return {
    version: CLI_VERSION,
    groups: HELP_GROUPS.filter((group) => !name || group.name === name).map(
      (group) => ({
        name: group.name,
        summary: group.summary,
        commands: rowsOf(group.name).map(({ command, usage, operation }) => ({
          command,
          usage,
          ...(operation ? { operation } : {}),
        })),
      }),
    ),
    globalOptions: globalOptions(),
  };
}

/** Edits between two words, a swap of neighbours counting as one. */
function distance(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) =>
      i === 0 ? j : j === 0 ? i : 0,
    ),
  );
  for (let i = 1; i <= a.length; i += 1)
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      rows[i]![j] = Math.min(
        rows[i - 1]![j]! + 1,
        rows[i]![j - 1]! + 1,
        rows[i - 1]![j - 1]! + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        rows[i]![j] = Math.min(rows[i]![j]!, rows[i - 2]![j - 2]! + 1);
    }
  return rows[a.length]![b.length]!;
}

/** The candidates close to `word`, closest first. */
function closest(word: string, candidates: string[]): string[] {
  const limit = Math.max(1, Math.floor(word.length * 0.4));
  return candidates
    .map((candidate) => ({
      candidate,
      score:
        word.length >= 3 && candidate.startsWith(word)
          ? 0.5
          : distance(word, candidate),
    }))
    .filter(({ score }) => score <= limit)
    .sort((a, b) => a.score - b.score)
    .map(({ candidate }) => candidate);
}

function suggest(words: string[]): string[] {
  const [first = "", second] = words;
  const groups = isHelpGroup(first)
    ? [first]
    : closest(first, [...GROUP_NAMES]).slice(0, 3);
  if (second === undefined) return groups;
  return groups.flatMap((group) => {
    const commands = rowsOf(group)
      .map((row) => row.command.slice(group.length + 1))
      .filter(Boolean);
    const matches = commands.includes(second)
      ? [second]
      : closest(second, commands).slice(0, 3);
    return matches.length
      ? matches.map((command) => `${group} ${command}`)
      : isHelpGroup(first)
        ? []
        : [group];
  });
}

/** An unknown command: the closest matches, never the whole list. */
export function formatUnknownCommand(words: string[]): string {
  const shown = words.slice(0, 2);
  if (shown.length === 1 && isHelpGroup(shown[0]))
    return `sokosumi ${shown[0]} needs a command. Run sokosumi help ${shown[0]} for its commands.`;
  const suggestions = suggest(shown).slice(0, 3);
  const group = isHelpGroup(shown[0]) ? shown[0] : undefined;
  return [
    `Unknown command: sokosumi ${shown.join(" ")}.`,
    ...(suggestions.length
      ? [
          "Did you mean:",
          ...suggestions.map((command) => `  sokosumi ${command}`),
        ]
      : []),
    group
      ? `Run sokosumi help ${group} for the ${group} commands.`
      : "Run sokosumi help for the command groups.",
  ].join("\n");
}
