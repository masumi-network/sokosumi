/**
 * The option names argv parsing accepts. Each list is the single source:
 * `ValueOptionName` and `CliOptions` derive from them.
 */
export const GLOBAL_VALUE_OPTIONS = [
  "agent-name",
  "api-url",
  "auth-url",
  "client-id",
  "oauth-port",
  "oauth-timeout-ms",
] as const;

const VALUE_OPTION_NAMES = [
  ...GLOBAL_VALUE_OPTIONS,
  "search",
  "limit",
  "scope",
  "capability",
  "channel",
  "id",
  "metadata-json",
  "metadata-file",
  "name",
  "caption",
  "company",
  "company-logo",
  "url",
  "base-url",
  "description",
  "image",
  "priority",
  "api-key-name",
  "api-key-expires-at",
  /** `coworkers api-key --chat-room-id ROOM_ID`: a chat runtime key for that Room. */
  "chat-room-id",
  /** `coworkers api-key --key-days N`: the key expires N days from now. */
  "key-days",
  /** `coworkers provision|register|update --chat-runtime-owner me|USER_ID|EMAIL|none`. */
  "chat-runtime-owner",
  "coworker-id",
  /** `coworkers setup --vendor-name NAME`: the Vendor it creates when you have none. */
  "vendor-name",
  /** `coworkers setup --agent-dir DIR`: where it installs the ACP agent. */
  "agent-dir",
  "event-id",
  "status",
  "comment",
  /** `skills install --agent NAME`, repeatable; `coworkers setup --agent codex|claude-code`. */
  "agent",
  /** `skills install --skill NAME`, repeatable. */
  "skill",
  "input-json",
  "input-file",
  "max-credits",
  "resource",
  "method",
  "idempotency-key",
  "agent-id",
  "vendor-id",
  "workspace-id",
  "organization-id",
  "organization-slug",
  "provider",
  "model",
  "hermes-path",
  "hermes-home",
  "runtime-directory",
  "timeout-ms",
  /** `runtime serve --acp "<agent command>"`. */
  "acp",
  /** `runtime serve --cwd DIR`: the agent's working directory. */
  "cwd",
  /** `runtime serve --agent-env NAME`, repeatable: a variable the agent inherits. */
  "agent-env",
  /** `runtime serve --agent-home DIR`: the agent's only writable directory and HOME. */
  "agent-home",
  /** `runtime serve --allow-inference-host HOST[:PORT]`, repeatable: the agent's only egress. */
  "allow-inference-host",
  "result-file",
  "email",
  "slug",
  "description-file",
  "project-id",
  "assignee-user-id",
  "to",
  "relation",
  "note",
  "parent",
  "after",
  "due",
  "sort",
  "suite",
  "cases",
  "repeats",
  "soko-bot-version",
  "cuso-version",
  "out",
  "query",
  "file",
  "cursor",
  /** `tasks create|update|list --label NAME`, repeatable. */
  "label",
  /** `tasks update --remove-label NAME`, repeatable. */
  "remove-label",
  /** `tasks wait --task TASK_ID`. */
  "task",
  /** `tasks wait --timeout 10m`. */
  "timeout",
] as const;

export type ValueOptionName = (typeof VALUE_OPTION_NAMES)[number];

/** Value options that collect into an array when given more than once. */
const REPEATED_VALUE_OPTION_NAMES = [
  "agent",
  "skill",
  "capability",
  "channel",
  "query",
  "label",
  "remove-label",
  "agent-env",
  "allow-inference-host",
] as const satisfies readonly ValueOptionName[];

const BOOLEAN_OPTION_NAMES = [
  "create-api-key",
  "details",
  "personal",
  "unassign",
  "clear-project",
  "include-subtasks",
  "first",
  "detach",
  "wait",
  "tick",
  "markdown",
  "summary-md",
  "check",
  /** `help --all`. */
  "all",
  "global",
  "project",
  "yes",
  /** `runtime key-import --chat`: a chat runtime key. */
  "chat",
  /** `runtime serve --once`: answer one turn, then exit. */
  "once",
  /** `coworkers setup --renew-key`: replace a valid stored chat key (revokes the old one). */
  "renew-key",
  /** `coworkers setup --model-key-stdin`: Claude Code's model credential, piped in. */
  "model-key-stdin",
] as const;

export const GLOBAL_BOOLEAN_FLAG_BY_TOKEN = {
  "--preprod": "preprod",
  "--api-key-stdin": "api-key-stdin",
  "--json": "json",
  "-h": "help",
  "--help": "help",
  "-v": "version",
  "--version": "version",
} as const;

type RepeatedValueOptionName = (typeof REPEATED_VALUE_OPTION_NAMES)[number];
type BooleanOptionName =
  | (typeof BOOLEAN_OPTION_NAMES)[number]
  | (typeof GLOBAL_BOOLEAN_FLAG_BY_TOKEN)[keyof typeof GLOBAL_BOOLEAN_FLAG_BY_TOKEN];

type ValueOptions = {
  [Name in ValueOptionName]?: Name extends RepeatedValueOptionName
    ? string | string[]
    : string;
};
type BooleanOptions = { [Name in BooleanOptionName]?: boolean };

export interface CliOptions extends ValueOptions, BooleanOptions {
  [key: string]: string | string[] | boolean | undefined;
  /** `update --version X`: the release to install. */
  "pin-version"?: string;
}

export const VALUE_OPTIONS = new Set<string>(VALUE_OPTION_NAMES);
export const REPEATED_VALUE_OPTIONS = new Set<string>(
  REPEATED_VALUE_OPTION_NAMES,
);
export const BOOLEAN_OPTIONS = new Set<string>(BOOLEAN_OPTION_NAMES);
