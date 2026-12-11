import type {
  InputFieldSchemaType,
  InputSchemaSchemaType,
} from "@sokosumi/masumi/schemas";
import { InputType, InputValidation } from "@sokosumi/masumi/types";
import { isOptional } from "@/components/job-input/util";
import { flattenInputs } from "@/lib/schemas/job";
import type { CoworkerOption } from "@/lib/types/coworker";
import { parseMentions } from "@/lib/utils/mention-parser";

/** More than this many inputs and the optional ones fold behind "N more". */
export const AGENT_BRIEF_MAX_VISIBLE_OPTIONAL = 4;
/** A select with more options than this lists them in the hint only. */
const MAX_INLINE_OPTIONS = 4;

export interface AgentBriefInput {
  id: string;
  name: string;
  hint: string | null;
  /** Choices to show beside the name, when few enough to read inline. */
  inlineOptions: string[];
  /** Every choice, for the hint. */
  options: string[];
  isMultiple: boolean;
}

export type AgentBriefFileKind = "image" | "video" | "audio" | "pdf";

/** A file the agent takes: the person attaches it to the Task. */
export interface AgentBriefAttachment {
  id: string;
  /** Empty when the agent takes any file, or one we cannot name. */
  kinds: AgentBriefFileKind[];
  /** The input's own name, unless it only says "file". */
  name: string | null;
  isOptional: boolean;
}

export interface AgentBriefInputs {
  attachments: AgentBriefAttachment[];
  required: AgentBriefInput[];
  optional: AgentBriefInput[];
}

/**
 * The one marketplace agent a brief is written for: the description must
 * mention exactly one known agent. None, or several, and the brief stays away.
 */
export function pickBriefAgentId(
  description: string,
  agentIds: ReadonlySet<string>,
): string | null {
  const mentioned = new Set(
    parseMentions(description)
      .map((mention) => mention.id)
      .filter((id) => agentIds.has(id)),
  );
  if (mentioned.size !== 1) return null;
  return mentioned.values().next().value ?? null;
}

/**
 * A marketplace coworker that takes Tasks but not chat. Writing its Task is
 * the whole hand-off, so the composer introduces it.
 */
export function isTaskOnlyCoworker(
  option: CoworkerOption | null | undefined,
): option is CoworkerOption {
  if (!option || (option.kind ?? "coworker") !== "coworker") return false;
  const capabilities = option.capabilities ?? [];
  return capabilities.includes("tasks") && !capabilities.includes("chat");
}

function optionsOf(field: InputFieldSchemaType): string[] {
  if (
    field.type === InputType.OPTION ||
    field.type === InputType.MULTISELECT ||
    field.type === InputType.RADIO_GROUP
  ) {
    return field.data.values;
  }
  return [];
}

/** A placeholder is sample text for an empty box, so it never explains. */
function hintOf(field: InputFieldSchemaType): string | null {
  const data: { description?: string | null } = field.data ?? {};
  return data.description?.trim() || null;
}

/**
 * A choice about the attached file itself, like Knight's `mediaType`. An
 * "Output format" of image or video is the person's choice and stays.
 */
const ABOUT_THE_FILE = /media|file|upload|attach/i;
const ABOUT_THE_RESULT = /output|result|format/i;

function describesTheFile(field: InputFieldSchemaType): boolean {
  const label = `${field.id} ${field.name}`;
  return ABOUT_THE_FILE.test(label) && !ABOUT_THE_RESULT.test(label);
}

const GENERIC_FILE_NAME = /^(files?|uploads?|attachments?)$/i;

/**
 * A lone free-text input the description can stand in for. A "Website URL"
 * or "Brand name" is a fact the person must be told to give, so it stays.
 */
const PROMPT_LIKE =
  /prompt|query|request|description|instruction|brief|idea|topic/i;

const FREE_TEXT: ReadonlySet<string> = new Set([
  InputType.STRING,
  InputType.TEXT,
  InputType.TEXTAREA,
]);

const FILE_KIND_PATTERNS: readonly [AgentBriefFileKind, RegExp][] = [
  ["image", /^(image\/|\.(png|jpe?g|gif|webp|svg|heic|avif)$)/],
  ["video", /^(video\/|\.(mp4|mov|webm|mkv|avi)$)/],
  ["audio", /^(audio\/|\.(mp3|wav|m4a|ogg|flac)$)/],
  ["pdf", /^(application\/pdf|\.pdf)$/],
];

/**
 * The kinds of file an `accept` list names. One entry we cannot name, and the
 * file is just "a file", so the brief never promises less than the agent takes.
 */
function fileKindsOf(field: InputFieldSchemaType): AgentBriefFileKind[] {
  if (field.type !== InputType.FILE) return [];
  const accept =
    field.validations?.find(
      (validation) => validation.validation === InputValidation.ACCEPT,
    )?.value ?? field.data.accept;
  const entries = String(accept ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  const kinds = new Set<AgentBriefFileKind>();
  for (const entry of entries) {
    const match = FILE_KIND_PATTERNS.find(([, pattern]) => pattern.test(entry));
    if (!match) return [];
    kinds.add(match[0]);
  }
  return [...kinds];
}

function hasDefault(field: InputFieldSchemaType): boolean {
  const value =
    field.data && "default" in field.data ? field.data.default : undefined;
  if (value === undefined || value === null || value === "") return false;
  return !Array.isArray(value) || value.length > 0;
}

/**
 * What an agent asks for, split into files to attach, what it needs and what
 * helps. Left out, because the Coworker fills them: `none` notes, `hidden`
 * fields, `inferableIds` (Core's list of inputs the Coworker can work out), a
 * choice an attached file already answers (image or video), an optional
 * input with a default, and the only free-text input when it reads like a
 * prompt, which the description itself fills.
 */
export function describeAgentInputs(
  schema: InputSchemaSchemaType,
  inferableIds: ReadonlySet<string> = new Set(),
): AgentBriefInputs {
  const fields = flattenInputs(schema);
  const result: AgentBriefInputs = {
    attachments: [],
    required: [],
    optional: [],
  };
  const fileKinds = new Set<string>(fields.flatMap(fileKindsOf));
  for (const field of fields) {
    if (
      field.type === InputType.NONE ||
      field.type === InputType.HIDDEN ||
      inferableIds.has(field.id)
    ) {
      continue;
    }
    if (field.type === InputType.FILE) {
      result.attachments.push({
        id: field.id,
        kinds: fileKindsOf(field),
        name:
          field.name && !GENERIC_FILE_NAME.test(field.name.trim())
            ? field.name.trim()
            : null,
        isOptional: isOptional(field),
      });
      continue;
    }
    const options = optionsOf(field);
    if (
      options.length > 0 &&
      describesTheFile(field) &&
      options.every((option) => fileKinds.has(option.trim().toLowerCase()))
    ) {
      continue;
    }
    if (isOptional(field) && hasDefault(field)) continue;
    const input: AgentBriefInput = {
      id: field.id,
      name: field.name,
      hint: hintOf(field),
      inlineOptions: options.length <= MAX_INLINE_OPTIONS ? options : [],
      options,
      isMultiple: field.type === InputType.MULTISELECT,
    };
    (isOptional(field) ? result.optional : result.required).push(input);
  }
  const freeText = fields.filter(
    (field) => FREE_TEXT.has(field.type) && !inferableIds.has(field.id),
  );
  const [onlyFreeText] = freeText;
  if (
    freeText.length === 1 &&
    onlyFreeText &&
    PROMPT_LIKE.test(`${onlyFreeText.id} ${onlyFreeText.name}`)
  ) {
    result.required = result.required.filter(
      (input) => input.id !== onlyFreeText.id,
    );
    result.optional = result.optional.filter(
      (input) => input.id !== onlyFreeText.id,
    );
  }
  return result;
}
