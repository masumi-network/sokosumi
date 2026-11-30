import type { Company } from "@sokosumi/core-client";

export const COMPANY_TABS = [
  "profile",
  "team",
  "holidays",
  "fundraising",
] as const;
export type CompanyTab = (typeof COMPANY_TABS)[number];

/** The tabs the caller gets: a member sees their own row and holidays only. */
export function tabsFor(access: Company["access"]): CompanyTab[] {
  return access.manage ? [...COMPANY_TABS] : ["team", "holidays"];
}

/** A whole number from what someone typed, with "$", "," and spaces allowed; null when empty, undefined when it is not a number. */
export function parseWholeNumber(text: string): number | null | undefined {
  const trimmed = text.replace(/[$,\s]/g, "");
  if (trimmed === "") return null;
  return /^\d+$/.test(trimmed) ? Number(trimmed) : undefined;
}

/** The person's name for an id, or the id's absence. */
export function personNameOf(
  people: readonly { id: string; name: string }[],
  id: string | null,
): string | null {
  return people.find((person) => person.id === id)?.name ?? null;
}
