import type { DataRoomTreeRow } from "@sokosumi/core-client";

/**
 * What investors usually ask to see, in the order a room is read. Each item
 * owns a folder in the room (its translated label), where its Upload puts
 * files; a file elsewhere counts when its name says what it is.
 */
export const CHECKLIST_ITEMS = [
  { id: "pitchDeck", keywords: ["deck", "pitchdeck", "pitch", "teaser"] },
  { id: "capTable", keywords: ["cap table", "captable", "cap-table"] },
  {
    id: "incorporation",
    keywords: ["incorporation", "articles", "bylaws", "handelsregister"],
  },
  {
    id: "financials",
    keywords: ["financial", "p&l", "balance sheet", "forecast", "budget"],
  },
  { id: "contracts", keywords: ["contract", "agreement", "nda"] },
  { id: "team", keywords: ["team", "cv", "resume", "org chart"] },
] as const;

export type ChecklistItemId = (typeof CHECKLIST_ITEMS)[number]["id"];

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A keyword as a whole word, plural allowed: "team" matches "Team.pdf", not "steam". */
function mentions(path: string, keyword: string): boolean {
  return new RegExp(`(^|[^a-z0-9])${escape(keyword)}s?([^a-z0-9]|$)`).test(
    path.toLowerCase(),
  );
}

/** The first file that covers each item, or null while it is missing. */
export function checklistStatus(
  rows: readonly DataRoomTreeRow[],
  folderOf: (id: ChecklistItemId) => string,
): { id: ChecklistItemId; folder: string; file: string | null }[] {
  const files = rows.filter((row) => row.kind === "file");
  return CHECKLIST_ITEMS.map(({ id, keywords }) => {
    const folder = folderOf(id);
    const prefix = `${folder.toLowerCase()}/`;
    const found =
      files.find((row) => row.path.toLowerCase().startsWith(prefix)) ??
      files.find((row) => keywords.some((word) => mentions(row.path, word)));
    return { id, folder, file: found?.name ?? null };
  });
}
