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
  /\bco-?workers?\b/i,
];

/** Core adds the one button; the words carry no link of their own. */
const LINK = /https?:\/\/|\bwww\.|mailto:|\]\(/i;

/** Digits, with a decimal or thousands separator inside. */
const NUMBER = /\d+(?:[.,]\d+)*/g;

function numbersIn(text: string): string[] {
  return text.match(NUMBER) ?? [];
}

/** Every number written in the facts, at any depth. */
function factNumbers(facts: unknown, into = new Set<string>()): Set<string> {
  if (typeof facts === "number") {
    for (const n of numbersIn(String(facts))) into.add(n);
  } else if (typeof facts === "string") {
    for (const n of numbersIn(facts)) into.add(n);
  } else if (Array.isArray(facts)) {
    for (const item of facts) factNumbers(item, into);
  } else if (facts && typeof facts === "object") {
    for (const value of Object.values(facts)) factNumbers(value, into);
  }
  return into;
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
  if (LINK.test(text))
    return {
      ok: false,
      reason:
        "It has a link. Leave links out: the email gets one button to the step.",
    };
  const allowed = factNumbers(facts);
  const invented = numbersIn(text).filter((n) => !allowed.has(n));
  if (invented.length > 0)
    return {
      ok: false,
      reason: `It has numbers that are not in the facts (${[...new Set(invented)].join(", ")}). Use only the facts' numbers, or say it in words.`,
    };
  return { ok: true };
}
