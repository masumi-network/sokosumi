/** A Cuso the member works with, as the "which business?" email lists it. */
export interface BusinessChoice {
  sokoBotId: string;
  businessName: string;
  organizationName: string;
  websiteUrl: string;
  createdAt: Date;
}

/**
 * The member's businesses in the order the question numbers them: oldest
 * Cuso first, so a Cuso hired after the question adds to the end and never
 * renumbers the list the member is answering.
 */
export function businessChoices<T extends BusinessChoice>(cusos: T[]): T[] {
  return cusos.toSorted(
    (a, b) =>
      a.createdAt.getTime() - b.createdAt.getTime() ||
      a.sokoBotId.localeCompare(b.sokoBotId),
  );
}

function siteHost(websiteUrl: string): string | null {
  try {
    return new URL(websiteUrl).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** How the question lists a business: its name, and its site to tell twins apart. */
export function businessLabel(choice: BusinessChoice): string {
  const host = siteHost(choice.websiteUrl);
  return host ? `${choice.businessName} (${host})` : choice.businessName;
}

const NUMBER = /^#?(\d+)[.)]?$/;

function normalized(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[.!?,;:]+$/, "");
}

/**
 * The business the member's answer picks: the first line of what they wrote,
 * read as the number the question gave it or as one business's exact name,
 * organization name or site. Null when it names none, or more than one: Core
 * never guesses (ADR 0093 decision 4).
 */
export function pickBusiness<T extends BusinessChoice>(
  answer: string,
  choices: T[],
): T | null {
  const line =
    answer
      .split("\n")
      .map((part) => part.trim())
      .find(Boolean) ?? "";
  const number = NUMBER.exec(line)?.[1];
  if (number) return choices[Number(number) - 1] ?? null;
  const name = normalized(line);
  if (!name) return null;
  const named = choices.filter((choice) =>
    [choice.businessName, choice.organizationName, siteHost(choice.websiteUrl)]
      .flatMap((value) => (value ? [normalized(value)] : []))
      .includes(name),
  );
  return named.length === 1 ? (named[0] ?? null) : null;
}
