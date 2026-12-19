import type { Company, CompanyProfile } from "@sokosumi/core-client";
import type { useFormatter } from "next-intl";

/** A whole number from what someone typed, with "$", "," and spaces allowed; null when empty, undefined when it is not a number. */
export function parseWholeNumber(text: string): number | null | undefined {
  const trimmed = text.replace(/[$,\s]/g, "");
  if (trimmed === "") return null;
  return /^\d+$/.test(trimmed) ? Number(trimmed) : undefined;
}

/** A round priced at its full target: post-money and the share of the company sold (0–1). Null unless both amounts are finite and above zero. */
export function roundMath(
  targetUsd: number | null,
  preMoneyUsd: number | null,
): { postMoneyUsd: number; sold: number } | null {
  if (!(targetUsd && preMoneyUsd && targetUsd > 0 && preMoneyUsd > 0))
    return null;
  const postMoneyUsd = preMoneyUsd + targetUsd;
  if (!Number.isFinite(postMoneyUsd)) return null;
  return { postMoneyUsd, sold: targetUsd / postMoneyUsd };
}

/** `roundMath`, formatted: USD post-money and a percent that never rounds a real share to 0% or 100%. */
export function formatPriced(
  format: Pick<ReturnType<typeof useFormatter>, "number">,
  targetUsd: number | null,
  preMoneyUsd: number | null,
  notation?: "compact",
): { postMoney: string; sold: string } | null {
  const math = roundMath(targetUsd, preMoneyUsd);
  if (!math) return null;
  const percent = (value: number) =>
    format.number(value, { style: "percent", maximumFractionDigits: 1 });
  return {
    postMoney: format.number(math.postMoneyUsd, {
      style: "currency",
      currency: "USD",
      notation,
      maximumFractionDigits: notation ? 1 : 0,
    }),
    sold:
      math.sold < 0.001
        ? `<${percent(0.001)}`
        : math.sold > 0.999
          ? `>${percent(0.999)}`
          : percent(math.sold),
  };
}

/** The person's name for a row id, or the id's absence. */
export function personNameOf(
  people: readonly { id: string | null; name: string }[],
  id: string | null,
): string | null {
  if (id === null) return null;
  return people.find((person) => person.id === id)?.name ?? null;
}

/**
 * What tells a person apart in the list: the account for a member, whose
 * row id appears on their first write; the row id for someone without one.
 */
export function personKey(person: {
  id: string | null;
  userId: string | null;
}): string {
  return person.userId ?? person.id ?? "";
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
  return company.people.filter(
    (person) => person.id !== null && away.has(person.id),
  );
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

/** The facts a data room's Company page is read for, in the order the form asks. */
export const PROFILE_FACTS = [
  "legalName",
  "legalForm",
  "jurisdiction",
  "registrationNumber",
  "incorporated",
  "registeredOffice",
  "contactEmail",
  "vatId",
] as const;
export type ProfileFact = (typeof PROFILE_FACTS)[number];

/** Which of the facts a room needs are filled in, and which are not. */
export function profileCompleteness(profile: CompanyProfile | null): {
  filled: number;
  total: number;
  missing: ProfileFact[];
} {
  const missing = PROFILE_FACTS.filter((fact) => !profile?.legal[fact]?.trim());
  return {
    filled: PROFILE_FACTS.length - missing.length,
    total: PROFILE_FACTS.length,
    missing,
  };
}

/** Nothing recorded yet: the overview shows the first steps instead of empty cards. The team is the members, so it never counts. */
export function isFreshCompany(company: Company): boolean {
  return (
    company.profile.source !== "profile" &&
    company.rooms.length === 0 &&
    company.rounds.length === 0
  );
}
