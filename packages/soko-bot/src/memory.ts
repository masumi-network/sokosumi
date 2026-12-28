import { SOKO_BOT_MEMORY_LIMITS } from "./policy.js";

const SECTION_KEYS = [
  "activeGoals",
  "decisions",
  "preferences",
  "followUps",
  "blockers",
] as const;

const SECTION_TITLES: Record<(typeof SECTION_KEYS)[number], string> = {
  activeGoals: "Active goals",
  decisions: "Decisions",
  preferences: "Preferences",
  followUps: "Follow-ups",
  blockers: "Blockers",
};

export const SOKO_BOT_SENSITIVE_VALUE_PLACEHOLDER = "[Sensitive value removed]";
const CONNECTION_URL_WITH_CREDENTIALS =
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/?#@]+@[^\s/?#]+/i;
const PRIVATE_KEY_MATERIAL = /-----BEGIN(?: [A-Z0-9]+)* PRIVATE KEY-----/i;
const BEARER_LABEL = /\bbearer\b/gi;
const BEARER_GOVERNANCE_VALUES = new Set([
  "authentication",
  "credentials",
  "scheme",
  "token",
]);
const KNOWN_SECRET_VALUE =
  /\b(?:(?:sk-(?:live-|test-)?|(?:sk|rk|pk)_(?:live|test)_|(?:sk|rk)_restricted_|gh[pousr]_|glpat-|xox[baprs]-)[a-z0-9_-]{12,}|AKIA[A-Z0-9]{16}|AIza[a-z0-9_-]{30,})\b/i;
const JWT_VALUE = /\beyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\b/i;
const PAYMENT_IDENTIFIER = /\b(?:pi|pm|tok|src|cus|ch)_[a-z0-9]{12,}\b/i;
const CREDENTIAL_LABEL =
  /\b(?:api[ _-]*(?:key|token)|(?:access|refresh|auth)[ _-]*token|client[ _-]*secret|private[ _-]*key|password|passwd|pwd|authorization|secret|token)\b/gi;
const EXPLICIT_SECRET_LABEL =
  /\b(?:api[ _-]*(?:key|token)|(?:access|refresh|auth)[ _-]*token|client[ _-]*secret|private[ _-]*key|card[ _-]*(?:number|no)|payment[ _-]*(?:id|identifier|token)|password|passwd|pwd|authorization|secret|token|cvv|cvc)\b/gi;
const BENIGN_SECRET_GOVERNANCE_PREDICATES = new Set([
  "changed",
  "disabled",
  "enabled",
  "expired",
  "generated",
  "managed",
  "required",
  "reset",
  "revoked",
  "rotated",
  "stored",
  "updated",
]);
const PREFIXED_SNAKE_SECRET_ASSIGNMENT =
  /\b(?:[a-z0-9]+_)+(?:password|passwd|pwd|secret_access_key|secret_key|secret|api_key|api_token|access_token|refresh_token|auth_token|private_key)\s*[:=]\s*\S+/i;
const PREFIXED_CAMEL_SECRET_ASSIGNMENT =
  /\b[a-z][a-z0-9]*(?:Password|Passwd|Pwd|SecretAccessKey|SecretKey|Secret|ApiKey|ApiToken|AccessToken|RefreshToken|AuthToken|PrivateKey)\s*[:=]\s*\S+/i;
const TERSE_GOVERNANCE_LABEL_AND_TOPIC =
  /^(password|token|api key|private key|client secret)\s+(\S+)$/i;
type TerseGovernanceLabel =
  | "password"
  | "token"
  | "api key"
  | "private key"
  | "client secret";
const TERSE_GOVERNANCE_TOPICS: Record<
  TerseGovernanceLabel,
  ReadonlySet<string>
> = {
  password: new Set(["must", "policy", "requirements", "reset"]),
  token: new Set(["refresh", "rotation"]),
  "api key": new Set(["ownership", "rotation"]),
  "private key": new Set(["custody", "generation"]),
  "client secret": new Set(["access", "governance"]),
};
const COMMON_WEAK_SECRET_VALUES = new Set([
  "abcdef",
  "changeme",
  "huntertwo",
  "letmein",
  "password",
  "qwerty",
  "secret",
  "swordfish",
]);
const PAYMENT_SECURITY_CODE_LABEL = /\b(?:cvv|cvc)\b/gi;
const CARD_NUMBER_CANDIDATE = /(?:\d[ -]?){13,19}/g;
/**
 * A UUID's digit-only groups can pass as a Luhn-valid card number
 * (`33559564-8375-4519-…`): about 1 in 28,000 random ids did, which blanked
 * record ids in admin payloads and failed their response schema.
 */
const UUID_VALUE =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

export interface SokoBotMemory {
  activeGoals: string[];
  decisions: string[];
  preferences: string[];
  followUps: string[];
  blockers: string[];
}

export interface ParseSokoBotMemoryOptions {
  secretHandling?: "redact" | "reject";
  /**
   * A write rejects entries under a heading it does not know: Joseph merged
   * "Decisions / preferences" into one heading, and both sections, the
   * owner's invoice-filing rule among them, were saved as "None".
   */
  unknownSections?: "drop" | "reject";
  /**
   * The writer's version keeps rule evidence: a mark at the end of a
   * Decisions entry, however spelled, is not part of the rule's length.
   */
  ruleMarks?: boolean;
  /**
   * The writer's version keeps a saved rule unless the save names it: entries
   * under `## Dropped` name those rules (`sokoBotMemoryDrops`) and are not
   * part of the memory.
   */
  drops?: boolean;
}

/** The heading a writer lists the rules it removes under. It is never saved. */
export const SOKO_BOT_DROPPED_HEADING = "Dropped";

export class SokoBotMemorySecretError extends Error {
  constructor() {
    super("Soko Bot memory contains credentials or payment secrets");
    this.name = "SokoBotMemorySecretError";
  }
}

export function createEmptySokoBotMemory(): SokoBotMemory {
  return {
    activeGoals: [],
    decisions: [],
    preferences: [],
    followUps: [],
    blockers: [],
  };
}

function isValidCardNumber(value: string): boolean {
  const digits = value.replaceAll(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let doubleDigit = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = Number(digits[index]);
    if (doubleDigit) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    doubleDigit = !doubleDigit;
  }
  return sum % 10 === 0;
}

/**
 * A card number stands on its own; a digit run sitting inside a longer
 * alphanumeric token is an identifier, not a card. UUIDs are the common case:
 * `01a03f23-0fd8-72c5-9572-30751931fe0b` contains the 13-digit dash-separated
 * run `5-9572-30751931`, which passes Luhn. Treating that as a card blanked
 * event ids out of admin payloads and task ids out of the bot's own answers.
 */
function containsCardNumber(text: string): boolean {
  const value = text.replace(UUID_VALUE, "x");
  for (const match of value.matchAll(CARD_NUMBER_CANDIDATE)) {
    // The pattern can swallow a trailing separator, which would push the
    // boundary check onto the following word. Trimmed by index rather than by
    // an anchored regex: `/[ -]+$/` backtracks from every start position, which
    // is quadratic on a long run of spaces (CodeQL js/polynomial-redos).
    let end = match[0].length;
    while (end > 0) {
      const character = match[0][end - 1];
      if (character !== " " && character !== "-") break;
      end -= 1;
    }
    const candidate = match[0].slice(0, end);
    const start = match.index ?? 0;
    const before = value[start - 1];
    const after = value[start + candidate.length];
    if (isAsciiLetter(before) || isAsciiLetter(after)) continue;
    if (isValidCardNumber(candidate)) return true;
  }
  return false;
}

function skipWhitespace(value: string, start: number): number {
  let cursor = start;
  while (cursor < value.length && value[cursor]?.trim() === "") cursor += 1;
  return cursor;
}

function readNonWhitespaceToken(
  value: string,
  start: number,
): { end: number; value: string } | null {
  if (start >= value.length || value[start]?.trim() === "") return null;
  let end = start + 1;
  while (end < value.length && value[end]?.trim() !== "") end += 1;
  return { end, value: value.slice(start, end) };
}

function isAsciiLetter(value: string | undefined): boolean {
  if (!value) return false;
  const code = value.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiWordCharacter(value: string | undefined): boolean {
  if (!value) return false;
  const code = value.charCodeAt(0);
  return isAsciiLetter(value) || (code >= 48 && code <= 57) || value === "_";
}

function readAsciiWord(
  value: string,
  start: number,
): { end: number; value: string } | null {
  if (!isAsciiLetter(value[start])) return null;
  let end = start + 1;
  while (isAsciiLetter(value[end])) end += 1;
  return { end, value: value.slice(start, end).toLowerCase() };
}

function secretLabelMatches(value: string): IterableIterator<RegExpMatchArray> {
  return value.matchAll(CREDENTIAL_LABEL);
}

function containsBearerCredential(value: string): boolean {
  for (const match of value.matchAll(BEARER_LABEL)) {
    const labelEnd = (match.index ?? 0) + match[0].length;
    let cursor = skipWhitespace(value, labelEnd);
    if (cursor === labelEnd) continue;
    const candidateStart = cursor;
    while (
      cursor < value.length &&
      value[cursor]?.trim() !== "" &&
      value[cursor] !== "," &&
      value[cursor] !== ";"
    ) {
      cursor += 1;
    }
    while (
      cursor > candidateStart &&
      ".)]}".includes(value[cursor - 1] ?? "")
    ) {
      cursor -= 1;
    }
    if (cursor === candidateStart) continue;
    const candidate = value.slice(candidateStart, cursor).toLowerCase();
    if (!BEARER_GOVERNANCE_VALUES.has(candidate)) return true;
  }
  return false;
}

function looksLikeCredentialValue(value: string): boolean {
  const candidate = /^[a-z]+\.$/i.test(value) ? value.slice(0, -1) : value;
  if (COMMON_WEAK_SECRET_VALUES.has(candidate.toLowerCase())) return true;
  return /[^a-z]/i.test(candidate) || candidate.length >= 24;
}

function containsSeparatorlessCredentialValue(value: string): boolean {
  for (const match of secretLabelMatches(value)) {
    const labelEnd = (match.index ?? 0) + match[0].length;
    const candidateStart = skipWhitespace(value, labelEnd);
    if (candidateStart === labelEnd) continue;
    const candidate = readNonWhitespaceToken(value, candidateStart)?.value;
    if (candidate && looksLikeCredentialValue(candidate)) return true;
  }
  return false;
}

function containsDescribedSecretAssignment(value: string): boolean {
  for (const match of secretLabelMatches(value)) {
    let cursor = (match.index ?? 0) + match[0].length;
    if (value[cursor] === '"' || value[cursor] === "'") cursor += 1;
    cursor = skipWhitespace(value, cursor);

    const firstWord = readAsciiWord(value, cursor);
    if (!firstWord) continue;
    cursor = firstWord.end;
    let operator = firstWord.value;
    if (operator === "value") {
      const secondWordStart = skipWhitespace(value, cursor);
      if (secondWordStart === cursor) continue;
      const secondWord = readAsciiWord(value, secondWordStart);
      if (!secondWord || secondWord.value !== "is") continue;
      operator = "value is";
      cursor = secondWord.end;
    } else if (!["equal", "equals", "is", "was"].includes(operator)) {
      continue;
    }
    if (isAsciiWordCharacter(value[cursor])) continue;

    cursor = skipWhitespace(value, cursor);
    const openingQuote = value[cursor] === '"' || value[cursor] === "'";
    if (openingQuote) cursor = skipWhitespace(value, cursor + 1);
    const candidate = readNonWhitespaceToken(value, cursor)?.value;
    if (!candidate) continue;
    if (openingQuote) return true;
    if (
      operator === "equal" ||
      operator === "equals" ||
      operator === "value is"
    ) {
      return true;
    }
    if (!BENIGN_SECRET_GOVERNANCE_PREDICATES.has(candidate.toLowerCase())) {
      return true;
    }
  }
  return false;
}

function containsExplicitSecretAssignment(value: string): boolean {
  for (const match of value.matchAll(EXPLICIT_SECRET_LABEL)) {
    let cursor = (match.index ?? 0) + match[0].length;
    if (value[cursor] === '"' || value[cursor] === "'") cursor += 1;
    cursor = skipWhitespace(value, cursor);
    if (value[cursor] !== ":" && value[cursor] !== "=") continue;
    cursor = skipWhitespace(value, cursor + 1);
    if (value[cursor] === '"' || value[cursor] === "'") {
      cursor = skipWhitespace(value, cursor + 1);
    }
    if (readNonWhitespaceToken(value, cursor)) return true;
  }
  return false;
}

function containsPaymentSecurityCode(value: string): boolean {
  for (const match of value.matchAll(PAYMENT_SECURITY_CODE_LABEL)) {
    let cursor = skipWhitespace(value, (match.index ?? 0) + match[0].length);
    if (value[cursor] === ":" || value[cursor] === "=") {
      cursor = skipWhitespace(value, cursor + 1);
    }
    const digitStart = cursor;
    while (cursor < value.length) {
      const code = value.charCodeAt(cursor);
      if (code < 48 || code > 57) break;
      cursor += 1;
    }
    const digitCount = cursor - digitStart;
    if (
      (digitCount === 3 || digitCount === 4) &&
      !isAsciiWordCharacter(value[cursor])
    ) {
      return true;
    }
  }
  return false;
}

function containsPrefixedSecretAssignment(value: string): boolean {
  return (
    PREFIXED_SNAKE_SECRET_ASSIGNMENT.test(value) ||
    PREFIXED_CAMEL_SECRET_ASSIGNMENT.test(value)
  );
}

function toTerseGovernanceLabel(value: string): TerseGovernanceLabel | null {
  const normalized = value.toLowerCase();
  switch (normalized) {
    case "password":
    case "token":
    case "api key":
    case "private key":
    case "client secret":
      return normalized;
    default:
      return null;
  }
}

function isBenignTerseGovernance(value: string): boolean {
  const match = TERSE_GOVERNANCE_LABEL_AND_TOPIC.exec(value.trim());
  const label = match?.[1] ? toTerseGovernanceLabel(match[1]) : null;
  const rawTopic = match?.[2];
  if (!label || !rawTopic) return false;

  const topic = rawTopic.endsWith(".") ? rawTopic.slice(0, -1) : rawTopic;
  return TERSE_GOVERNANCE_TOPICS[label].has(topic.toLowerCase());
}

function containsStandaloneLabeledSecretValue(value: string): boolean {
  if (isBenignTerseGovernance(value)) return false;

  for (const match of secretLabelMatches(value)) {
    const matchIndex = match.index ?? 0;
    const labelEnd = matchIndex + match[0].length;
    const candidateStart = skipWhitespace(value, labelEnd);
    if (candidateStart === labelEnd) continue;
    const candidate = readNonWhitespaceToken(value, candidateStart);
    if (!candidate || skipWhitespace(value, candidate.end) !== value.length) {
      continue;
    }

    // Entry/clause boundaries make a single trailing word an explicit value,
    // while leaving mid-sentence credential-governance mentions as prose.
    const prefix = value.slice(0, matchIndex).trimEnd();
    const beginsEntryOrClause =
      prefix.length === 0 || /[:;([{\-–—]$/.test(prefix);
    if (beginsEntryOrClause) return true;
  }
  return false;
}

/**
 * Credential material without the card number check. For a URL path: a digit run that passes the card
 * checksum alone is no credential there (1 in 10 ISBN-13 values passes it).
 */
export function containsSokoBotCredentialMaterial(value: string): boolean {
  return (
    CONNECTION_URL_WITH_CREDENTIALS.test(value) ||
    PRIVATE_KEY_MATERIAL.test(value) ||
    containsBearerCredential(value) ||
    KNOWN_SECRET_VALUE.test(value) ||
    JWT_VALUE.test(value) ||
    PAYMENT_IDENTIFIER.test(value) ||
    containsExplicitSecretAssignment(value) ||
    containsPrefixedSecretAssignment(value) ||
    containsDescribedSecretAssignment(value) ||
    containsStandaloneLabeledSecretValue(value) ||
    containsSeparatorlessCredentialValue(value) ||
    containsPaymentSecurityCode(value)
  );
}

export function containsSokoBotSensitiveMaterial(value: string): boolean {
  return containsSokoBotCredentialMaterial(value) || containsCardNumber(value);
}

/**
 * Removes an entire untrusted value when it contains credential or payment
 * material. Whole-value replacement avoids leaking fragments around unusual
 * separators and keeps every Core/runtime presentation boundary consistent.
 */
export function redactSokoBotSensitiveText(value: string): string {
  return containsSokoBotSensitiveMaterial(value)
    ? SOKO_BOT_SENSITIVE_VALUE_PLACEHOLDER
    : value;
}

/**
 * How well a saved rule has held up, written by the dream at the end of a
 * Decisions entry: `[confirmed ×3, last 2026-12-18]` or
 * `[unconfirmed since 2026-12-01]`. An entry without it is a rule from before
 * rules carried evidence, and stays as it is.
 */
export type SokoBotRuleEvidence =
  | { state: "confirmed"; times: number; last: string }
  | { state: "unconfirmed"; since: string };

const RULE_EVIDENCE =
  / \[(?:confirmed [×x](\d{1,4}), last (\d{4}-\d{2}-\d{2})|unconfirmed since (\d{4}-\d{2}-\d{2}))\]$/;

/** The longest evidence Core writes; a rule may be this much over the entry limit. */
const RULE_EVIDENCE_ROOM = " [confirmed ×9999, last 2026-12-18]".length;

const isRealDate = (date: string): boolean => {
  const parsed = new Date(`${date}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === date
  );
};

interface SokoBotRule {
  rule: string;
  evidence: SokoBotRuleEvidence | null;
}

/** A rule and its evidence; brackets that are not valid evidence stay text. */
export function parseSokoBotRule(entry: string): SokoBotRule {
  const match = RULE_EVIDENCE.exec(entry);
  if (!match) return { rule: entry, evidence: null };
  const rule = entry.slice(0, match.index);
  const [, times, last, since] = match;
  if (times && last)
    return Number(times) >= 1 && isRealDate(last)
      ? { rule, evidence: { state: "confirmed", times: Number(times), last } }
      : { rule: entry, evidence: null };
  return since && isRealDate(since)
    ? { rule, evidence: { state: "unconfirmed", since } }
    : { rule: entry, evidence: null };
}

/**
 * Decisions as rules alone, for a reader that acts on them (mail triage) or
 * shows them to a person: evidence is for the nightly review only.
 */
export function sokoBotRuleTexts(decisions: readonly string[]): string[] {
  return decisions.map((entry) => parseSokoBotRule(entry).rule);
}

export function renderSokoBotRule(
  rule: string,
  evidence: SokoBotRuleEvidence | null,
): string {
  if (!evidence) return rule;
  return evidence.state === "confirmed"
    ? `${rule} [confirmed ×${evidence.times}, last ${evidence.last}]`
    : `${rule} [unconfirmed since ${evidence.since}]`;
}

/**
 * A mark a writer left at the end of a rule: `[confirmed]`, `[unconfirmed]`
 * or evidence in Core's form, however it garbled the count and date, with or
 * without the space before it, in markdown emphasis, or before a full stop.
 * A bracket with other words in it (`[confirmed by Anna on Monday]`) is the
 * rule's own.
 */
const RULE_MARK =
  /[*_]{0,3}\[(confirmed|unconfirmed)(?:[\s,×x\d-]|last|since)*\][*_]{0,3}[.!]?$/i;

interface MarkedRule {
  /** The rule without any mark. */
  rule: string;
  /** A bare `[confirmed]` or `[unconfirmed]`, the outermost one. */
  claim: "confirmed" | "unconfirmed" | null;
  /** Evidence written out in full, as copied or as invented. */
  written: SokoBotRuleEvidence | null;
}

function readRuleMarks(entry: string): MarkedRule {
  let rule = entry;
  let claim: MarkedRule["claim"] = null;
  let written: SokoBotRuleEvidence | null = null;
  for (let match = RULE_MARK.exec(rule); match; match = RULE_MARK.exec(rule)) {
    const mark = rule
      .slice(match.index)
      .replaceAll(/[*_]/g, "")
      .trim()
      .replace(/[.!]$/, "");
    // Evidence in full is a copy; anything shorter or garbled is a claim.
    const evidence = parseSokoBotRule(` ${mark}`).evidence;
    if (evidence) written ??= evidence;
    else claim ??= match[1]?.toLowerCase() as "confirmed" | "unconfirmed";
    rule = rule.slice(0, match.index).trimEnd();
  }
  return { rule, claim, written };
}

const ruleTokens = (rule: string): string[] =>
  rule
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

/** A rule's words alone: case, quotes, dashes, punctuation and spacing do not count. */
const ruleKey = (rule: string): string => ruleTokens(rule).join(" ");

const RULE_WORD_LENGTH = 4;

/**
 * The words that carry a rule's meaning, for telling how alike two texts
 * are: no short words, and each cut to its first letters so that "notes"
 * and "note", "sharing" and "share" count as one.
 */
const ruleWords = (text: string): Set<string> =>
  new Set(
    ruleTokens(text)
      .filter((word) => word.length >= RULE_WORD_LENGTH)
      .map((word) => word.slice(0, RULE_WORD_LENGTH)),
  );

/** How much of two rules' words they share, from 0 to 1. */
function ruleOverlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  const all = a.size + b.size - shared;
  return all === 0 ? 0 : shared / all;
}

/** Above this share of common words, a rule is a rewording of an earlier one. */
const REWORDED_RULE_OVERLAP = 0.6;
/** The share that is enough when the writer also copied the earlier rule's evidence. */
const COPIED_EVIDENCE_OVERLAP = 0.4;

const sameEvidence = (
  a: SokoBotRuleEvidence | null,
  b: SokoBotRuleEvidence | null,
): boolean =>
  a !== null &&
  b !== null &&
  renderSokoBotRule("", a) === renderSokoBotRule("", b);

/** Words that turn a rule around: with one added or removed it is another rule. */
const TURNING_WORDS = new Set([
  "never",
  "not",
  "no",
  "don",
  "dont",
  "without",
  "always",
  "stop",
  "avoid",
  "nie",
  "nicht",
  "kein",
  "keine",
  "immer",
]);

function sameDirection(a: ReadonlySet<string>, b: ReadonlySet<string>) {
  for (const word of TURNING_WORDS)
    if (a.has(word) !== b.has(word)) return false;
  return true;
}

function strongerEvidence(
  a: SokoBotRuleEvidence | null,
  b: SokoBotRuleEvidence | null,
): SokoBotRuleEvidence | null {
  if (!a || !b) return a ?? b;
  if (a.state === "confirmed" && b.state === "confirmed")
    return a.times > b.times || (a.times === b.times && a.last >= b.last)
      ? a
      : b;
  if (a.state === "confirmed") return a;
  if (b.state === "confirmed") return b;
  return a.since <= b.since ? a : b;
}

/**
 * The earlier rule each of `next` continues, if any: the same words first,
 * then the closest rewording, each earlier rule once. An earlier rule that
 * is left over and reads like a kept one was merged into it and adds its
 * evidence when that is the stronger.
 */
function earlierRules(
  previous: readonly SokoBotRule[],
  next: readonly string[],
  copied: ReadonlyArray<SokoBotRuleEvidence | null> = [],
): Array<SokoBotRule | undefined> {
  const before = new Map<string, SokoBotRule>();
  for (const parsed of previous) {
    const key = ruleKey(parsed.rule);
    const twin = before.get(key);
    before.set(key, {
      rule: parsed.rule,
      evidence: twin
        ? strongerEvidence(twin.evidence, parsed.evidence)
        : parsed.evidence,
    });
  }
  const nextKeys = next.map(ruleKey);
  const found: Array<SokoBotRule | undefined> = nextKeys.map((key) =>
    before.get(key),
  );
  const left = [...before]
    .filter(([key]) => !nextKeys.includes(key))
    .map(([key, parsed]) => ({
      parsed,
      tokens: new Set(ruleTokens(key)),
      words: ruleWords(key),
    }));
  const nextTokens = nextKeys.map((key) => ({
    tokens: new Set(ruleTokens(key)),
    words: ruleWords(key),
  }));
  const pairs = left
    .flatMap((earlier, from) =>
      nextTokens.map((later, to) => ({
        from,
        to,
        overlap: sameDirection(earlier.tokens, later.tokens)
          ? ruleOverlap(earlier.words, later.words)
          : 0,
      })),
    )
    .sort((a, b) => b.overlap - a.overlap);
  const close = pairs.filter((pair) => pair.overlap >= REWORDED_RULE_OVERLAP);
  // A rule rewritten further still continues the earlier one whose evidence
  // its writer copied onto it.
  const carried = pairs.filter(
    ({ from, to, overlap }) =>
      overlap >= COPIED_EVIDENCE_OVERLAP &&
      sameEvidence(copied[to] ?? null, left[from]?.parsed.evidence ?? null),
  );
  const given = new Set<number>();
  for (const { from, to } of [...close, ...carried]) {
    if (given.has(from) || found[to]) continue;
    found[to] = left[from]?.parsed;
    given.add(from);
  }
  for (const { from, to } of [...close, ...carried]) {
    const merged = left[from]?.parsed;
    const kept = found[to];
    if (given.has(from) || !merged || !kept) continue;
    found[to] = {
      rule: kept.rule,
      evidence: strongerEvidence(kept.evidence, merged.evidence),
    };
    given.add(from);
  }
  return found;
}

/**
 * The rules of the stored memory with only the evidence Core itself wrote:
 * what the last memory Core settled (`settled`) says about each rule. A bot
 * that never had one (its first save on a version that keeps evidence), or a
 * memory written since by a version that does not, cannot vouch for a
 * bracket, however it reads.
 */
export function trustedSokoBotRules(
  stored: readonly string[],
  settled: readonly string[] | null,
): string[] {
  const rules = stored.map((entry) => readRuleMarks(entry).rule);
  if (!settled) return rules;
  const earlier = earlierRules(settled.map(parseSokoBotRule), rules);
  return rules.map((rule, index) =>
    renderSokoBotRule(rule, earlier[index]?.evidence ?? null),
  );
}

/**
 * The evidence of the Decisions a bot is about to save, settled by Core so
 * the model never counts or dates. A rule keeps what it had, through any
 * rewording or merge; a rule marked `[confirmed]` in a dream counts one night
 * more (once per day); a rule marked `[unconfirmed]` starts over, which is
 * how a writer says it changed what the rule asks for; a rule that is new
 * starts unconfirmed today. Outside a dream nothing can be confirmed, and
 * evidence a writer invents counts for nothing. `previous` must be trusted
 * (`trustedSokoBotRules`).
 */
export function settleSokoBotRuleEvidence(
  previous: readonly string[],
  next: readonly string[],
  input: { today: string; dream: boolean },
): string[] {
  const marked = next.map(readRuleMarks);
  const earlier = earlierRules(
    previous.map(parseSokoBotRule),
    marked.map(({ rule }) => rule),
    marked.map(({ written }) => written),
  );
  const fresh: SokoBotRuleEvidence = {
    state: "unconfirmed",
    since: input.today,
  };
  return marked.map(({ rule, claim, written }, index) => {
    const known = earlier[index];
    if (!known) return renderSokoBotRule(rule, fresh);
    const was = known.evidence;
    if (claim === "unconfirmed")
      return renderSokoBotRule(
        rule,
        was?.state === "unconfirmed" ? was : fresh,
      );
    // Evidence written out confirms only when it is dated today: any other
    // date is a copy, of what Core wrote or of what someone slipped in.
    const confirms =
      input.dream &&
      (claim === "confirmed" ||
        (written?.state === "confirmed" && written.last === input.today));
    if (!confirms || (was?.state === "confirmed" && was.last === input.today))
      return renderSokoBotRule(rule, was);
    return renderSokoBotRule(rule, {
      state: "confirmed",
      times: was?.state === "confirmed" ? was.times + 1 : 1,
      last: input.today,
    });
  });
}

/** The sections whose entries stay until a save names them as dropped. */
export type SokoBotRuleSection = "decisions" | "preferences";
const RULE_SECTIONS: readonly SokoBotRuleSection[] = [
  "decisions",
  "preferences",
];

/** A saved rule a save named under `## Dropped`, as it stood, and why it went. */
export interface SokoBotDroppedRule {
  section: SokoBotRuleSection;
  rule: string;
  reason: string;
}

/** A saved rule a save left out and Core kept. */
export interface SokoBotRestoredRule {
  section: SokoBotRuleSection;
  rule: string;
  /** Not listed as dropped, listed without a reason, or with one that quotes nobody. */
  why: "unnamed" | "no_reason" | "no_quote";
}

interface RuleText {
  key: string;
  tokens: ReadonlySet<string>;
  words: ReadonlySet<string>;
  /**
   * Every token with a digit: "9am", "500" and "topic12" are often all
   * that tells two rules of one wording apart.
   */
  numbers: ReadonlySet<string>;
}

function ruleText(rule: string): RuleText {
  const tokens = ruleTokens(rule);
  const key = tokens.join(" ");
  return {
    key,
    tokens: new Set(tokens),
    words: ruleWords(key),
    numbers: new Set(tokens.filter((token) => /\p{N}/u.test(token))),
  };
}

const hasEvery = (of: ReadonlySet<string>, within: ReadonlySet<string>) =>
  [...of].every((token) => within.has(token));

/** Whether `later` holds the words and every number of `earlier`. */
const holds = (earlier: RuleText, later: RuleText): boolean =>
  ruleShare(earlier.words, later.words) >= CONTAINED_RULE_SHARE &&
  hasEvery(earlier.numbers, later.numbers);

/** A rule with at least this many meaningful words can live on inside a longer one. */
const CONTAINED_RULE_WORDS = 3;
/** The share of its words the longer rule must hold for that. */
const CONTAINED_RULE_SHARE = 0.8;

function ruleShare(of: ReadonlySet<string>, within: ReadonlySet<string>) {
  if (of.size < CONTAINED_RULE_WORDS) return 0;
  let shared = 0;
  for (const word of of) if (within.has(word)) shared += 1;
  return shared / of.size;
}

/**
 * Whether `later` is `earlier` extended or said shorter: one holds the
 * other's words, and no number the other does not have. Two wordings of one
 * rule merge into either this way.
 */
function heldIn(earlier: RuleText, later: RuleText): boolean {
  return (
    sameDirection(earlier.tokens, later.tokens) &&
    (holds(earlier, later) || holds(later, earlier))
  );
}

/**
 * Whether a listing under Dropped names this saved rule, in its words or
 * close to them. A number the rule does not have names another rule.
 */
function sameRule(saved: RuleText, listed: RuleText): boolean {
  if (!saved.key || !sameDirection(saved.tokens, listed.tokens)) return false;
  if (!hasEvery(listed.numbers, saved.numbers)) return false;
  return (
    ruleOverlap(saved.words, listed.words) >= REWORDED_RULE_OVERLAP ||
    ruleShare(saved.words, listed.words) >= CONTAINED_RULE_SHARE ||
    ruleShare(listed.words, saved.words) >= CONTAINED_RULE_SHARE
  );
}

/**
 * Whether `later` is `earlier` merged with other saved rules: it holds the
 * earlier rule's words, and every turning word it adds ("never", "always")
 * comes with another saved rule it holds. Without that a rule turned around
 * and lengthened would pass for the rule it was.
 */
function mergedInto(
  earlier: RuleText,
  later: RuleText,
  saved: readonly RuleText[],
): boolean {
  if (!holds(earlier, later)) return false;
  const held = saved.filter(
    (other) => other !== earlier && holds(other, later),
  );
  for (const word of TURNING_WORDS) {
    if (earlier.tokens.has(word) === later.tokens.has(word)) continue;
    if (earlier.tokens.has(word)) return false;
    if (!held.some((other) => other.tokens.has(word))) return false;
  }
  return held.length > 0;
}

const DROP_REASON = /^(.*)\breason\s*:\s*(.+)$/is;
/** Someone's words in double quotes, at least two of them. */
const QUOTED_WORDS = /["“„«]\s*[^"“”„«»\s]+(?:\s+[^"“”„«»\s]+)+\s*["”»]/u;

function readDrop(entry: string): { text: RuleText; reason: string } {
  const match = DROP_REASON.exec(entry);
  const rule = (match?.[1] ?? entry).replace(/[\s—–|(:;,-]+$/u, "");
  return {
    text: ruleText(readRuleMarks(rule).rule),
    reason: (match?.[2] ?? "").replace(/\)$/, "").trim(),
  };
}

/** Why a listing does not remove its rule, or null when it does. */
function dropRefusal(
  section: SokoBotRuleSection,
  reason: string | undefined,
): SokoBotRestoredRule["why"] | null {
  if (reason === undefined) return "unnamed";
  if (!reason) return "no_reason";
  return section === "preferences" && !QUOTED_WORDS.test(reason)
    ? "no_quote"
    : null;
}

/**
 * The Decisions and Preferences a save may write: what it wrote, plus every
 * saved rule it left out without saying so. A rewrite replaces the whole
 * memory, and a model that corrects one rule has dropped another it never
 * looked at; so a rule leaves only when the save lists it under `## Dropped`
 * with a reason (`drops`), and a preference only when that reason quotes the
 * words that changed it. A rule that lives on reworded, extended, merged into
 * another or moved to the other section is not gone. A kept rule goes back
 * where it stood, with the evidence it had. `stored` must be trusted
 * (`trustedSokoBotRules`).
 */
export function keepUnnamedSokoBotRules(input: {
  stored: Pick<SokoBotMemory, SokoBotRuleSection>;
  next: Pick<SokoBotMemory, SokoBotRuleSection>;
  drops: readonly string[];
}): Pick<SokoBotMemory, SokoBotRuleSection> & {
  restored: SokoBotRestoredRule[];
  dropped: SokoBotDroppedRule[];
  /** Saved rules the save listed as dropped and wrote all the same: they stay. */
  stillWritten: string[];
} {
  const saved = RULE_SECTIONS.flatMap((section) =>
    input.stored[section].map((entry) => {
      const rule =
        section === "decisions" ? parseSokoBotRule(entry).rule : entry;
      return { section, entry, rule, text: ruleText(rule) };
    }),
  );
  // Marks are read only where a writer may leave them: on what it wrote.
  const written = RULE_SECTIONS.flatMap((section) =>
    input.next[section].map((entry) => ({
      section,
      entry,
      text: ruleText(
        section === "decisions" ? readRuleMarks(entry).rule : entry,
      ),
    })),
  );
  type Saved = (typeof saved)[number];
  type Written = (typeof written)[number];
  const livesIn = new Map<Saved, Written>();
  for (const rule of saved) {
    const same = written.find((other) => other.text.key === rule.text.key);
    if (same) livesIn.set(rule, same);
  }
  // A rule written anew continues one saved rule in other words, the closest:
  // of two saved rules that differ in a detail, the one left out is missing.
  const savedKeys = new Set(saved.map((rule) => rule.text.key));
  const anew = written.filter((other) => !savedKeys.has(other.text.key));
  const reworded = saved
    .filter((rule) => !livesIn.has(rule) && rule.text.key)
    .flatMap((rule) =>
      anew.map((other) => ({
        rule,
        other,
        overlap: sameDirection(rule.text.tokens, other.text.tokens)
          ? ruleOverlap(rule.text.words, other.text.words)
          : 0,
      })),
    )
    .filter((pair) => pair.overlap >= REWORDED_RULE_OVERLAP)
    .sort((a, b) => b.overlap - a.overlap);
  const continued = new Set<Written>();
  for (const { rule, other } of reworded) {
    if (livesIn.has(rule) || continued.has(other)) continue;
    livesIn.set(rule, other);
    continued.add(other);
  }
  // Several saved rules can live on in one that holds them.
  const texts = saved.map((rule) => rule.text);
  for (const rule of saved) {
    if (livesIn.has(rule)) continue;
    const holder = written.find(
      (other) =>
        heldIn(rule.text, other.text) ||
        mergedInto(rule.text, other.text, texts),
    );
    if (holder) livesIn.set(rule, holder);
  }

  const named = input.drops.map(readDrop);
  const taken = new Set<(typeof named)[number]>();
  const restored: SokoBotRestoredRule[] = [];
  const dropped: SokoBotDroppedRule[] = [];
  const kept = (section: SokoBotRuleSection): string[] => {
    const out = written.filter((other) => other.section === section);
    let cursor = 0;
    for (const rule of saved) {
      if (rule.section !== section) continue;
      const here = livesIn.get(rule);
      if (here) {
        if (here.section === section) cursor = out.indexOf(here) + 1;
        continue;
      }
      // A listing in other words names one rule, the first it fits.
      const drop =
        named.find((other) => other.text.key === rule.text.key) ??
        named.find(
          (other) => !taken.has(other) && sameRule(rule.text, other.text),
        );
      if (drop) taken.add(drop);
      const why = dropRefusal(section, drop?.reason);
      if (drop && !why) {
        dropped.push({ section, rule: rule.entry, reason: drop.reason });
        continue;
      }
      out.splice(cursor, 0, { section, entry: rule.entry, text: rule.text });
      cursor += 1;
      restored.push({ section, rule: rule.rule, why: why ?? "unnamed" });
    }
    return out.map((other) => other.entry);
  };
  return {
    decisions: kept("decisions"),
    preferences: kept("preferences"),
    restored,
    dropped,
    stillWritten: saved
      .filter(
        (rule) =>
          named.some((other) => other.text.key === rule.text.key) &&
          written.some((other) => other.text.key === rule.text.key),
      )
      .map((rule) => rule.rule),
  };
}

/**
 * Evidence in Core's form at the end of an entry outside Decisions: no
 * writer may leave it there, so it is cut. The entry's words stay.
 */
export function withoutSokoBotRuleEvidence(entry: string): string {
  let text = entry;
  for (
    let parsed = parseSokoBotRule(text);
    parsed.evidence;
    parsed = parseSokoBotRule(text)
  )
    text = parsed.rule;
  return text;
}

/**
 * Unconfirmed rules that `minReviews` nightly reviews have passed over since
 * they were saved. `reviewDates` are the days (YYYY-MM-DD) a review ran, so
 * a bot that was idle or on another version for a while ages no rule. The
 * dream is told about them; nothing is dropped for age.
 */
export function unseenSokoBotRules(
  decisions: readonly string[],
  reviewDates: readonly string[],
  minReviews: number,
): string[] {
  return decisions.filter((entry) => {
    const { evidence } = parseSokoBotRule(entry);
    return (
      evidence?.state === "unconfirmed" &&
      reviewDates.filter((date) => date > evidence.since).length >= minReviews
    );
  });
}

const CHECK_WORDS_SHARED = 3;
const CHECK_SHARE = 0.5;

/**
 * Saved rules whose own words turn up in what was said (`texts`), for the
 * dream to look at first: a rule whose situation came up is the one to
 * confirm or correct. A hint from shared words, never a verdict.
 */
export function sokoBotRulesToCheck(
  decisions: readonly string[],
  texts: readonly string[],
): string[] {
  const said = ruleWords(texts.join(" "));
  return decisions.filter((entry) => {
    const words = ruleWords(parseSokoBotRule(entry).rule);
    let shared = 0;
    for (const word of words) if (said.has(word)) shared += 1;
    return shared >= CHECK_WORDS_SHARED && shared / words.size >= CHECK_SHARE;
  });
}

/**
 * Cuts an entry to the limit. A rule's evidence is not part of its length:
 * a rule within the limit is never cut by the evidence Core adds to it.
 */
function cutEntry(entry: string, marks: boolean): string {
  const max = SOKO_BOT_MEMORY_LIMITS.maxEntryLength;
  if (entry.length <= max) return entry;
  if (marks) {
    const { rule } = readRuleMarks(entry);
    return `${rule.slice(0, max)}${entry.slice(rule.length)}`.slice(
      0,
      max + 2 * RULE_EVIDENCE_ROOM,
    );
  }
  const { rule, evidence } = parseSokoBotRule(entry);
  if (!evidence) return entry.slice(0, max);
  return renderSokoBotRule(rule.slice(0, max), evidence);
}

function normalizeEntries(
  entries: readonly string[],
  secretHandling: "redact" | "reject",
  marks = false,
): string[] {
  return entries
    .map((entry) => entry.replaceAll(/\s+/g, " ").trim())
    .filter(Boolean)
    .map((entry) => {
      if (containsSokoBotSensitiveMaterial(entry)) {
        if (secretHandling === "reject") {
          throw new SokoBotMemorySecretError();
        }
        return SOKO_BOT_SENSITIVE_VALUE_PLACEHOLDER;
      }
      return cutEntry(entry, marks);
    })
    .slice(0, SOKO_BOT_MEMORY_LIMITS.maxEntriesPerSection);
}

export function renderSokoBotMemory(memory: SokoBotMemory): string {
  const sections = SECTION_KEYS.map((key) => {
    const entries = normalizeEntries(memory[key], "redact");
    const body =
      entries.length > 0 ? entries.map((entry) => `- ${entry}`) : ["- None"];
    return [`## ${SECTION_TITLES[key]}`, ...body].join("\n");
  });
  const markdown = ["# Soko Bot memory", ...sections, ""].join("\n\n");

  if (Buffer.byteLength(markdown, "utf8") > SOKO_BOT_MEMORY_LIMITS.maxBytes) {
    throw new Error("Soko Bot memory exceeds byte limit");
  }
  return markdown;
}

export function parseSokoBotMemory(
  markdown: string,
  options: ParseSokoBotMemoryOptions = {},
): SokoBotMemory {
  if (Buffer.byteLength(markdown, "utf8") > SOKO_BOT_MEMORY_LIMITS.maxBytes) {
    throw new Error("Soko Bot memory exceeds byte limit");
  }

  const memory = collectSokoBotMemoryEntries(markdown, options);
  const secretHandling = options.secretHandling ?? "redact";
  for (const key of SECTION_KEYS) {
    memory[key] = normalizeEntries(
      memory[key],
      secretHandling,
      options.ruleMarks === true && key === "decisions",
    );
  }
  return memory;
}

const isDroppedHeading = (heading: string): boolean =>
  heading.toLowerCase() === SOKO_BOT_DROPPED_HEADING.toLowerCase();

/**
 * The entries a writer listed under `## Dropped`: the saved rules it removes,
 * each with its reason. They are kept in the save's record, so one holding a
 * secret is refused like any other entry.
 */
export function sokoBotMemoryDrops(markdown: string): string[] {
  const drops: string[] = [];
  let listed = false;
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("## ")) listed = isDroppedHeading(line.slice(3).trim());
    else if (listed && line.startsWith("- ") && line !== "- None") {
      const entry = line.slice(2).replaceAll(/\s+/g, " ").trim();
      if (!entry) continue;
      if (containsSokoBotSensitiveMaterial(entry))
        throw new SokoBotMemorySecretError();
      drops.push(entry);
    }
  }
  return drops.slice(0, 2 * SOKO_BOT_MEMORY_LIMITS.maxEntriesPerSection);
}

/** Each section's entries as written, before the limits apply. */
function collectSokoBotMemoryEntries(
  markdown: string,
  options: ParseSokoBotMemoryOptions,
): SokoBotMemory {
  const memory = createEmptySokoBotMemory();
  const titleToKey = new Map(
    SECTION_KEYS.map(
      (key) => [SECTION_TITLES[key].toLowerCase(), key] as const,
    ),
  );
  let currentKey: (typeof SECTION_KEYS)[number] | null = null;
  let heading = "";

  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("## ")) {
      heading = line.slice(3).trim();
      currentKey = titleToKey.get(heading.toLowerCase()) ?? null;
      continue;
    }
    if (!line.startsWith("- ") || line === "- None") continue;
    if (currentKey) memory[currentKey].push(line.slice(2));
    else if (options.drops && isDroppedHeading(heading)) continue;
    else if (options.unknownSections === "reject")
      throw new Error(
        `Memory section "${heading}" is not one of ${SECTION_KEYS.map((key) => `"## ${SECTION_TITLES[key]}"`).join(", ")}; nothing was saved. Put each entry under one of those headings and save again.`,
      );
  }
  return memory;
}

/**
 * What saving this memory would lose: entries past a section's limit, and
 * the first words of entries cut to the entry length. The writer reports
 * them so the bot can merge or shorten instead of losing them unseen.
 */
export function sokoBotMemoryNotKept(
  markdown: string,
  options: Pick<ParseSokoBotMemoryOptions, "ruleMarks"> = {},
): string[] {
  const memory = collectSokoBotMemoryEntries(markdown, {});
  return SECTION_KEYS.flatMap((key) => {
    const entries = memory[key]
      .map((entry) => entry.replaceAll(/\s+/g, " ").trim())
      .filter(Boolean);
    // A rule's evidence is not part of its length (`cutEntry`).
    const length = (entry: string) =>
      (key === "decisions" && options.ruleMarks
        ? readRuleMarks(entry)
        : parseSokoBotRule(entry)
      ).rule.length;
    return [
      ...entries
        .slice(0, SOKO_BOT_MEMORY_LIMITS.maxEntriesPerSection)
        .filter(
          (entry) => length(entry) > SOKO_BOT_MEMORY_LIMITS.maxEntryLength,
        )
        .map(
          (entry) =>
            `${SECTION_TITLES[key]}: cut to ${SOKO_BOT_MEMORY_LIMITS.maxEntryLength} characters: "${entry.slice(0, 60)}…"`,
        ),
      ...entries
        .slice(SOKO_BOT_MEMORY_LIMITS.maxEntriesPerSection)
        .map((entry) => `${SECTION_TITLES[key]}: dropped: "${entry}"`),
    ];
  });
}

/** Canonical safe rendering for any persisted or legacy memory value. */
export function sanitizeSokoBotMemoryMarkdown(markdown: string): string {
  try {
    return renderSokoBotMemory(
      parseSokoBotMemory(markdown, { secretHandling: "redact" }),
    );
  } catch {
    return renderSokoBotMemory(createEmptySokoBotMemory());
  }
}
