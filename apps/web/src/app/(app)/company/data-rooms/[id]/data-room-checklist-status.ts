import type { DataRoomTreeRow } from "@sokosumi/core-client";

/**
 * What investors usually ask to see, in the order a room is read. Each item
 * owns one folder in the room, the same name whatever the viewer's language,
 * so colleagues never split an item over several folders. A file elsewhere
 * counts when its name or folder says what it is, in English, German or
 * Spanish.
 */
export const CHECKLIST_ITEMS = [
  {
    id: "pitchDeck",
    folder: "Pitch deck",
    keywords: ["deck", "pitchdeck", "pitch", "teaser", "presentación"],
  },
  {
    id: "capTable",
    folder: "Cap table",
    keywords: ["cap table", "captable", "cap-table", "capitalización"],
  },
  {
    id: "incorporation",
    folder: "Incorporation",
    keywords: [
      "incorporation",
      "articles",
      "bylaws",
      "handelsregister",
      "satzung",
      "gründung",
      "gründungsunterlagen",
      "constitución",
      "estatutos",
    ],
  },
  {
    id: "financials",
    folder: "Financials",
    keywords: [
      "financial",
      "p&l",
      "balance sheet",
      "forecast",
      "budget",
      "finanzen",
      "finanzas",
    ],
  },
  {
    id: "contracts",
    folder: "Contracts",
    keywords: [
      "contract",
      "agreement",
      "nda",
      "vertrag",
      "verträge",
      "contrato",
    ],
  },
  {
    id: "team",
    folder: "Team",
    keywords: [
      "team",
      "cv",
      "resume",
      "org chart",
      "lebenslauf",
      "lebensläufe",
      "organigramm",
      "organigrama",
      "equipo",
    ],
  },
] as const;

export type ChecklistItemId = (typeof CHECKLIST_ITEMS)[number]["id"];

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A keyword as a whole word, plural allowed: "team" matches "Team.pdf", not "steam". */
function mentions(path: string, keyword: string): boolean {
  return new RegExp(
    `(^|[^\\p{L}\\p{N}])${escape(keyword)}s?([^\\p{L}\\p{N}]|$)`,
    "u",
  ).test(path.toLowerCase());
}

/**
 * The first file that covers each item, or null while it is missing, and the
 * folder its Upload uses: an existing one spelled differently ("financials")
 * is reused rather than doubled.
 */
export function checklistStatus(
  rows: readonly DataRoomTreeRow[],
): { id: ChecklistItemId; folder: string; file: string | null }[] {
  const files = rows.filter((row) => row.kind === "file");
  return CHECKLIST_ITEMS.map(({ id, folder, keywords }) => {
    const existing = rows.find(
      (row) =>
        row.kind === "folder" &&
        row.path.toLowerCase() === folder.toLowerCase(),
    );
    const prefix = `${folder.toLowerCase()}/`;
    const found =
      files.find((row) => row.path.toLowerCase().startsWith(prefix)) ??
      files.find((row) => keywords.some((word) => mentions(row.path, word)));
    return {
      id,
      folder: existing?.path ?? folder,
      file: found?.name ?? null,
    };
  });
}
