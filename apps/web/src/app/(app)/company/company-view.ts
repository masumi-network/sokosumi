import type { Company, CompanyProfile } from "@sokosumi/core-client";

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

/** The people away on `day` (YYYY-MM-DD), in list order. */
export function awayOn(
  company: Pick<Company, "people" | "leave">,
  day: string,
): Company["people"] {
  const away = new Set(
    company.leave
      .filter((row) => row.from <= day && day <= row.to)
      .map((row) => row.personId),
  );
  return company.people.filter((person) => away.has(person.id));
}

/** The next stretch of leave starting on or after `day`, soonest first. */
export function upcomingLeave(
  leave: Company["leave"],
  day: string,
): Company["leave"] {
  return leave
    .filter((row) => row.to >= day)
    .sort((a, b) => a.from.localeCompare(b.from));
}

const PROFILE_FIELDS = [
  "legalName",
  "legalForm",
  "jurisdiction",
  "registrationNumber",
  "incorporated",
  "registeredOffice",
  "businessAddress",
  "contactEmail",
  "vatId",
] as const;

/** How many of the facts a room needs are filled in, out of all of them. */
export function profileCompleteness(profile: CompanyProfile | null): {
  filled: number;
  total: number;
} {
  const total = PROFILE_FIELDS.length + 2;
  if (!profile) return { filled: 0, total };
  const legal = PROFILE_FIELDS.filter((field) =>
    Boolean(profile.legal[field]?.trim()),
  ).length;
  return {
    filled:
      legal +
      (profile.tradingName ? 1 : 0) +
      (profile.headcount !== null ? 1 : 0),
    total,
  };
}
