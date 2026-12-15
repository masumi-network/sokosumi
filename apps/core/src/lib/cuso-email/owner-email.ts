/**
 * The check an email Cuso writes to an owner on his own passes before it
 * leaves (docs/features/cmo-recovery-emails.md). A refusal names the reason,
 * so Cuso can write it again once.
 */

export interface OwnerEmailDraft {
  subject: string;
  body: string;
}

export type OwnerEmailCheck = { ok: true } | { ok: false; reason: string };

const OWNER_EMAIL_MAX_WORDS = 150;

/** Sokosumi and the features CMO never names (apps/cmo/AGENTS.md). */
const SOKOSUMI_WORDS: readonly RegExp[] = [
  /\bsokosumi\b/i,
  /\bmasumi\b/i,
  /\bcontent studio\b/i,
  /\bimage studio\b/i,
  /\bsoko ?bot\b/i,
  // Coworkers the feature, not the owner's colleagues ("your coworkers").
  /\b(?:ai|agent|hire|hired|hiring)\s+co-?workers?\b/i,
  /[a-z,]\s+Co-?workers?\b/,
];

/** Core adds the one button; the words carry no link of their own. */
const LINK = /https?:\/\/|\bwww\.|mailto:|\]\(/i;

/** A bare address such as `app.cmo.xyz/strategy` or `sam@acme.com`. */
const DOMAIN = /\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b(?:\/\S*)?/gi;

/** Digits, with a decimal or thousands separator inside. */
const NUMBER = /\d+(?:[.,]\d+)*/g;

/** A thousands separator: `1,840` and `1.840` both read as `1840`. */
const THOUSANDS = /(\d)[.,](?=\d{3}(?!\d))/g;

function numbersIn(text: string): string[] {
  return (text.match(NUMBER) ?? []).map((n) => n.replace(THOUSANDS, "$1"));
}

/** Every string and number in the facts, at any depth. */
function factTexts(facts: unknown, into: string[] = []): string[] {
  if (typeof facts === "number" || typeof facts === "string") {
    into.push(String(facts));
  } else if (Array.isArray(facts)) {
    for (const item of facts) factTexts(item, into);
  } else if (facts && typeof facts === "object") {
    for (const value of Object.values(facts)) factTexts(value, into);
  }
  return into;
}

/** Addresses that are not the business's own name from the facts. */
function domainsNotIn(text: string, factText: string): string[] {
  // Only the bare domain the facts give; with a path it is an address.
  return (text.match(DOMAIN) ?? []).filter(
    (domain) =>
      domain.includes("/") || !factText.includes(domain.toLowerCase()),
  );
}

export function checkOwnerEmail(
  draft: OwnerEmailDraft,
  facts: unknown,
): OwnerEmailCheck {
  const subject = draft.subject.trim();
  const body = draft.body.trim();
  if (!subject || !body)
    return { ok: false, reason: "Write both a subject and a body." };
  const words = body.split(/\s+/).length;
  if (words > OWNER_EMAIL_MAX_WORDS)
    return {
      ok: false,
      reason: `The body has ${words} words; keep it to ${OWNER_EMAIL_MAX_WORDS} or fewer.`,
    };
  const text = `${subject}\n${body}`;
  if (SOKOSUMI_WORDS.some((word) => word.test(text)))
    return {
      ok: false,
      reason:
        "It names Sokosumi or one of its features. Write only about CMO and the owner's business.",
    };
  if (text.includes("—"))
    return {
      ok: false,
      reason: "It has an em dash. Use a full stop or a comma instead.",
    };
  const known = factTexts(facts);
  const knownText = known.join("\n").toLowerCase();
  if (LINK.test(text) || domainsNotIn(text, knownText).length > 0)
    return {
      ok: false,
      reason:
        "It has a link. Leave links out: the email gets one button to the step.",
    };
  const allowed = new Set(known.flatMap(numbersIn));
  const invented = numbersIn(text).filter((n) => !allowed.has(n));
  if (invented.length > 0)
    return {
      ok: false,
      reason: `It has numbers that are not in the facts (${[...new Set(invented)].join(", ")}). Use only the facts' numbers, and leave any other number out.`,
    };
  return { ok: true };
}
