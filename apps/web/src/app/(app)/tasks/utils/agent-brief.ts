import type {
  InputFieldSchemaType,
  InputSchemaSchemaType,
} from "@sokosumi/masumi/schemas";
import { InputType } from "@sokosumi/masumi/types";
import { isOptional } from "@/components/job-input/util";
import { flattenInputs } from "@/lib/schemas/job";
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

export interface AgentBriefInputs {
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

function hintOf(field: InputFieldSchemaType): string | null {
  const data: { description?: string | null; placeholder?: string | null } =
    field.data ?? {};
  const hint = data.description?.trim() || data.placeholder?.trim();
  return hint ? hint : null;
}

/**
 * What an agent asks for, split into what it needs and what helps. `none`
 * fields are notes and `hidden` fields are filled by the caller, so neither
 * is something to write in the brief.
 */
export function describeAgentInputs(
  schema: InputSchemaSchemaType,
): AgentBriefInputs {
  const result: AgentBriefInputs = { required: [], optional: [] };
  for (const field of flattenInputs(schema)) {
    if (field.type === InputType.NONE || field.type === InputType.HIDDEN) {
      continue;
    }
    const options = optionsOf(field);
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
  return result;
}
