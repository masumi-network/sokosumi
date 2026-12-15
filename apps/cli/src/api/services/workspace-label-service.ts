import { CliError } from "../../cli/errors.js";
import type { CoreHttpClient } from "../http-client.js";
import { parseApiResponse } from "../models/api-response.js";
import { asRecord } from "../models/parse-helpers.js";
import { fetchOrganizationWorkspaces } from "./organization-workspace-service.js";

const LABELS_PATH = "/v1/drive/labels";

interface WorkspaceLabel {
  id: string;
  displayName: string;
}

/** Core's `normalizeFileLabelName` (`packages/utils/src/file-vocabulary.ts`): names match on this form. */
export function normalizeLabelName(value: string): string {
  return value
    .normalize("NFC")
    .replace(/\s+/gu, " ")
    .trim()
    .toLocaleLowerCase("en-US");
}

/** The Drive scope of a Workspace: `me`, or `org` with the organization's id. */
function scopeParams(organizationId: string | null): Record<string, string> {
  return organizationId === null
    ? { scope: "me" }
    : { scope: "org", organizationId };
}

/** The organization id behind `--organization-slug`, or null for the personal Workspace. */
export async function resolveOrganizationId(
  client: CoreHttpClient,
  slug: string | undefined,
  signal?: AbortSignal,
): Promise<string | null> {
  if (slug === undefined) return null;
  const { organizationWorkspaces } = await fetchOrganizationWorkspaces(
    client,
    signal,
  );
  const match = organizationWorkspaces.find(
    (item) => item.slug === slug.trim(),
  );
  if (!match) throw new Error(`You are not a member of organization ${slug}`);
  return match.organizationId;
}

async function fetchTaskLabels(
  client: CoreHttpClient,
  organizationId: string | null,
  signal?: AbortSignal,
): Promise<WorkspaceLabel[]> {
  const params = new URLSearchParams({
    ...scopeParams(organizationId),
    kind: "TAG",
  });
  const { data } = parseApiResponse(
    await client.get<unknown>(`${LABELS_PATH}?${params}`, signal),
  );
  if (!Array.isArray(data))
    throw new Error("Invalid label response: expected a list");
  return data.map(parseLabel);
}

function parseLabel(raw: unknown): WorkspaceLabel {
  const label = asRecord(raw);
  if (
    typeof label.id !== "string" ||
    !label.id ||
    typeof label.displayName !== "string"
  )
    throw new Error("Invalid label response: expected id and displayName");
  return { id: label.id, displayName: label.displayName };
}

/**
 * The tag ids for `names` in one Workspace. With `create`, a name the
 * Workspace lacks becomes a new tag; without it, the name is an error.
 */
export async function resolveLabelIds(
  client: CoreHttpClient,
  organizationId: string | null,
  names: readonly string[],
  { create }: { create: boolean },
  signal?: AbortSignal,
): Promise<string[]> {
  const byName = new Map(
    (await fetchTaskLabels(client, organizationId, signal)).map((label) => [
      normalizeLabelName(label.displayName),
      label.id,
    ]),
  );
  const ids: string[] = [];
  for (const name of names) {
    const key = normalizeLabelName(name);
    let id = byName.get(key);
    if (id === undefined) {
      if (!create)
        throw new CliError(
          "NOT_FOUND",
          `No label named "${name}" in this Workspace`,
        );
      id = await createTaskLabel(client, organizationId, name, signal);
      byName.set(key, id);
    }
    ids.push(id);
  }
  return [...new Set(ids)];
}

async function createTaskLabel(
  client: CoreHttpClient,
  organizationId: string | null,
  name: string,
  signal?: AbortSignal,
): Promise<string> {
  const body = {
    ...scopeParams(organizationId),
    kind: "TAG",
    displayName: name,
  };
  try {
    const response = parseApiResponse(
      await client.post<unknown>(LABELS_PATH, body, signal),
    );
    return parseLabel(response.data).id;
  } catch (error) {
    // A concurrent caller created the same name first: use theirs.
    const again = await fetchTaskLabels(client, organizationId, signal);
    const match = again.find(
      (label) =>
        normalizeLabelName(label.displayName) === normalizeLabelName(name),
    );
    if (match) return match.id;
    throw error;
  }
}
