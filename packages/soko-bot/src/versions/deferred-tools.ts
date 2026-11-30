import { z } from "zod";
import { cusoToolDescription } from "../cmo-texts.js";
import type { SokoBotCapability } from "../policy.js";
import { SOKO_BOT_TOOL_DESCRIPTIONS } from "../tool-contracts.js";
import type { SokoBotVersion } from "./types.js";

/** Meta-tool names exposed by the runner when `version.deferredTools` is true. */
export const FIND_TOOL_NAME = "find_tool" as const;
export const CALL_TOOL_NAME = "call_tool" as const;

/**
 * Core Soko Bot tools kept loaded directly (30 offered on v35+, 29 on pre-v35):
 * covers the highest-frequency turn operations — including live tables and
 * raster image generation — while deferring the ~131-tool long tail behind
 * `find_tool` and `call_tool`. Filtered by `offeredCapabilities` so a version
 * never receives a core tool it would not otherwise be offered.
 */
export const SOKO_BOT_CORE_CAPABILITIES = [
  // Context, skills, planning and memory
  "read_skill",
  "read_context",
  "refresh_context",
  "read_memory",
  "update_memory",
  "update_plan",
  // Tasks and delegation
  "list_tasks",
  "get_task_status",
  "create_task",
  "update_task",
  "reply_to_task",
  "find_coworkers",
  "list_followed_tasks",
  // Messaging and previews (`post_chat` only on pre-send_message versions)
  "send_message",
  "list_recipients",
  "post_chat",
  "preview_result",
  // Inbox and calendar
  "list_integrations",
  "search_inbox",
  "read_email",
  "list_calendar_events",
  // Schedules and waits
  "list_schedules",
  "create_schedule",
  "update_schedule",
  "wait_for",
  // Files, tables, images and web
  "list_files",
  "read_file",
  "upload_file",
  "create_table",
  "write_table_rows",
  "generate_image",
  "web_search",
  "web_fetch",
] as const satisfies readonly SokoBotCapability[];

/**
 * Core Cuso tools kept loaded directly (25 offered on `skillsOnDemand`).
 * Large save schemas (`save_strategy`, `save_brand_brain`, ~18.6k tokens combined)
 * stay deferred behind `find_tool`/`call_tool` so the tool list and prompt cache
 * stay fixed for the entire turn without mid-turn short-form expansion.
 */
export const CMO_CORE_CAPABILITIES = [
  // Context, skills, planning, reporting and memory
  "read_skill",
  "read_writing_skill",
  "refresh_context",
  "update_plan",
  "report_update",
  "update_memory",
  // Cuso on-demand context reads
  "read_calendar",
  "read_strategy",
  "read_brand_brain",
  "read_report",
  "read_seo",
  // Social posts, statistics and month production
  "list_project_social_accounts",
  "get_posting_instructions",
  "list_social_posts",
  "list_social_post_statistics",
  "get_social_post",
  "update_social_post",
  "update_social_posts",
  "cancel_social_post",
  "schedule_social_post",
  "write_month_pieces",
  // Research, strategy and files
  "search_exa",
  "web_fetch",
  "list_files",
  "read_file",
  "write_strategy",
] as const satisfies readonly SokoBotCapability[];

const SOKO_CORE_SET: ReadonlySet<SokoBotCapability> = new Set(
  SOKO_BOT_CORE_CAPABILITIES,
);
const CMO_CORE_SET: ReadonlySet<SokoBotCapability> = new Set(
  CMO_CORE_CAPABILITIES,
);

export function coreCapabilitiesForVersion(
  version: Pick<SokoBotVersion, "profile">,
): ReadonlySet<SokoBotCapability> {
  return version.profile === "cmo" ? CMO_CORE_SET : SOKO_CORE_SET;
}

/**
 * Splits a turn's offered capabilities into directly-loaded core tools and
 * deferred tools. Returns every capability as `core` when `deferredTools` is off.
 */
export function splitDeferredCapabilities(
  version: Pick<SokoBotVersion, "profile" | "deferredTools">,
  capabilities: readonly SokoBotCapability[],
): {
  core: SokoBotCapability[];
  deferred: SokoBotCapability[];
} {
  if (!version.deferredTools) {
    return { core: [...capabilities], deferred: [] };
  }
  const coreSet = coreCapabilitiesForVersion(version);
  const core: SokoBotCapability[] = [];
  const deferred: SokoBotCapability[] = [];
  for (const capability of capabilities) {
    if (coreSet.has(capability)) core.push(capability);
    else deferred.push(capability);
  }
  return { core, deferred };
}

const INDEX_SUMMARY_MAX_CHARS = 96;

/** Derives a compact one-line summary directly from a tool's canonical description. */
export function deferredToolOneLiner(description: string): string {
  const collapsed = description.replace(/\s+/g, " ").trim();
  const firstSentence = collapsed.split(/(?<=[.!?])\s+/)[0] ?? collapsed;
  if (firstSentence.length <= INDEX_SUMMARY_MAX_CHARS) return firstSentence;
  const cut = firstSentence.slice(0, INDEX_SUMMARY_MAX_CHARS - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 40 ? cut.slice(0, lastSpace) : cut).replace(/[.,;:\s]+$/, "")}…`;
}

/**
 * Deterministic compact index of deferred tools placed in the static system
 * prompt. Derived from canonical tool descriptions so it never drifts.
 */
export function deferredToolsPromptSection(
  deferred: readonly SokoBotCapability[],
  version: Pick<SokoBotVersion, "texts">,
  descriptions?: Partial<Record<SokoBotCapability, string>>,
): string {
  if (deferred.length === 0) return "";
  const sorted = [...deferred].sort();
  const lines = sorted.map((capability) => {
    const desc =
      descriptions?.[capability] ??
      (version.texts === "cmo"
        ? cusoToolDescription(capability)
        : SOKO_BOT_TOOL_DESCRIPTIONS[capability]);
    return `- ${capability}: ${deferredToolOneLiner(desc)}`;
  });
  return [
    "# Deferred tools",
    `The tools below are available on demand through \`${FIND_TOOL_NAME}\` and \`${CALL_TOOL_NAME}\` with the same permissions and receipts as your direct tools.`,
    `- Before calling a deferred tool for the first time in a turn, call \`${FIND_TOOL_NAME}\` with its exact name(s) in \`names\` (up to 5 at once) or keywords in \`query\` to load its full description and input schema.`,
    `- Then invoke it via \`${CALL_TOOL_NAME}\` with \`{"name": "<tool_name>", "input": { ... }}\`.`,
    "- Use the matching specialized tool below via `find_tool` and `call_tool` (for example reading tables, checking generated images, social posts, or newsletters) rather than falling back to plain chat text or manual file workarounds.",
    "- Tools not listed in your direct tools or below are not available on this turn.",
    "",
    ...lines,
  ].join("\n");
}

export const FIND_TOOL_MAX_MATCHES = 5;

export const sokoBotFindToolInputSchema = z
  .object({
    query: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "Tool name or keywords describing what you need (e.g. 'newsletter', 'create_table', 'hire agent').",
      ),
    names: z
      .array(z.string().trim().min(1).max(100))
      .min(1)
      .max(FIND_TOOL_MAX_MATCHES)
      .optional()
      .describe(
        "Up to 5 exact deferred tool names from the Deferred tools index to load their full descriptions and input schemas at once.",
      ),
  })
  .strict();

export const sokoBotCallToolInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .describe("Exact capability name of the deferred tool to invoke."),
    input: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        "Arguments object matching the tool's input schema returned by find_tool.",
      ),
  })
  .strict();

export const FIND_TOOL_DESCRIPTION =
  "Load the full description and JSON input schema for up to 5 deferred tools listed under Deferred tools. Pass exact tool names in `names` (preferred when you see the name in the index) or keywords in `query`. Only tools permitted on this turn can be loaded.";

export const CALL_TOOL_DESCRIPTION =
  "Invoke a deferred tool by exact `name` with its validated `input` object (load its schema with `find_tool` first). Runs through the exact same Core permissions, validation, and receipts as a direct tool call.";
