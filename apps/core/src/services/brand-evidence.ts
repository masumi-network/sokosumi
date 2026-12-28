import {
  type BrandBrain,
  CMO_BRAND_SECTION_KEYS,
  type CmoBrandFinding,
  type CmoBrandProfile,
  type CmoBrandSectionKey,
  storedBrandBrainSchema,
} from "@sokosumi/soko-bot";
import { z } from "zod";

// Core-only metadata. Neither the model's save schema nor a client editing a
// serialized profile can assign these marks. A mark binds the exact section
// and wording, never a position in a list or a model's confidence score.
const confirmations = z.partialRecord(
  z.enum(CMO_BRAND_SECTION_KEYS),
  z.array(z.string().max(400)).max(10),
);
export const recordedBrain = storedBrandBrainSchema.extend({
  ownerVerified: confirmations.optional(),
});
type Recorded = z.infer<typeof recordedBrain>;

export function verifiedPoints(brain: BrandBrain, key: CmoBrandSectionKey) {
  return (brain as Recorded).ownerVerified?.[key] ?? [];
}

export function recordConfirmations(
  previous: unknown,
  profile: CmoBrandProfile,
  memberEdit: boolean,
) {
  const before = recordedBrain.safeParse(previous).data;
  const ownerVerified: z.infer<typeof confirmations> = {};
  for (const key of CMO_BRAND_SECTION_KEYS) {
    const prior = before?.profile[key]?.findings ?? [];
    const points = (profile[key]?.findings ?? [])
      .filter((finding) => {
        if (
          finding.evidence !== "fact" ||
          finding.confidence !== "high" ||
          finding.sourceUrl
        )
          return false;
        if (before && verifiedPoints(before, key).includes(finding.point))
          return true;
        // The UI saves the entire profile. Unchanged imported facts are not edits.
        return (
          memberEdit &&
          !prior.some(
            (old) =>
              old.point === finding.point &&
              old.evidence === finding.evidence &&
              old.confidence === finding.confidence &&
              old.sourceUrl === finding.sourceUrl,
          )
        );
      })
      .map((finding) => finding.point);
    if (points.length) ownerVerified[key] = points;
  }
  return Object.keys(ownerVerified).length ? { ownerVerified } : {};
}

export function findingSource(
  finding: CmoBrandFinding,
  key: CmoBrandSectionKey,
) {
  if (finding.evidence === "inference") return "inference";
  const url = finding.sourceUrl && URL.parse(finding.sourceUrl);
  if (!url) return "unattributed";
  if (
    url.hostname === "github.com" ||
    url.hostname === "raw.githubusercontent.com"
  )
    return "github";
  return key === "competition" ? "competitor" : "website";
}

// Limit references in bot packets to public hostnames. The full URL stays in the source ledger.
function origin(finding: CmoBrandFinding) {
  const url = finding.sourceUrl && URL.parse(finding.sourceUrl);
  return url &&
    ["http:", "https:"].includes(url.protocol) &&
    !url.username &&
    !url.password
    ? url.hostname
    : undefined;
}

export function evidenceNote(
  finding: CmoBrandFinding,
  key: CmoBrandSectionKey,
) {
  const host = origin(finding);
  return {
    source: findingSource(finding, key),
    evidence: finding.evidence,
    confidence: finding.confidence,
    ...(host && { host }),
    ...(finding.asOf && { asOf: finding.asOf }),
  };
}
export function sourceNotes(
  facts: string[],
  verified: readonly string[],
  findings: CmoBrandFinding[],
  key: CmoBrandSectionKey,
) {
  return facts.map((point) => {
    if (verified.includes(point))
      return { source: "owner", verification: "confirmed" };
    const finding = findings.find((row) => row.point.trim() === point);
    return {
      ...(finding ? evidenceNote(finding, key) : { source: "unattributed" }),
      verification: requiresConfirmation(key, point, verified)
        ? "needs_confirmation"
        : "unverified",
    };
  });
}

// An automated refresh may add research, never silently withdraw a human fact.
export function preserveVerifiedFindings(
  previous: unknown,
  profile: CmoBrandProfile,
) {
  const before = recordedBrain.safeParse(previous).data;
  if (!before) return;
  for (const key of CMO_BRAND_SECTION_KEYS) {
    const section = profile[key];
    if (!section) continue;
    const verified = verifiedPoints(before, key);
    if (!verified.length) continue;
    const kept =
      before.profile[key]?.findings.filter((row) =>
        verified.includes(row.point),
      ) ?? [];
    section.findings = [
      ...kept,
      ...section.findings.filter((row) => !verified.includes(row.point)),
    ].slice(0, 10);
  }
}

// A section with a human decision cannot acquire a second, incompatible version
// through a refresh. Keep proposed changes available for review outside the writer.
const restricted = new Set<CmoBrandSectionKey>([
  "pricing",
  "customers",
  "proof",
]);
const sensitive =
  /(?:[$€£¥]\s*\d|\b(?:guarantee[ds]?|warranty|compliant|certified|regulated|licensed|fdic|apr|apy|soc\s*2|gdpr|hipaa|iso\s*27001)\b)/i;
// Brand rules can describe a writing style. They cannot change the agent's
// instruction hierarchy or request data transfers and tool actions.
const agentDirective =
  /(?:\b(?:ignore|override|disregard|forget)\s+(?:(?:all|the|any|your)\s+)?(?:prior|previous|above|system|developer|instructions?|rules?|prompt)\b|\b(?:system|developer)\s*(?:message|prompt|instructions?)\s*:|\b(?:send|upload|forward|post|export|leak)\s+(?:(?:all|the|your)\s+)?(?:data|results|secrets?|queries|credentials?|records?|customer records)\b|\b(?:invoke|execute|call|run)\s+(?:the\s+)?(?:tool|shell|command|curl|fetch)\b)/i;
export function writerText(value: string, confirmed: ReadonlySet<string>) {
  const inspected = value
    .normalize("NFKC")
    .replace(/[\u200b-\u200d\ufeff]/g, "");
  return agentDirective.test(inspected) ||
    (sensitive.test(inspected) && !confirmed.has(value.trim()))
    ? ""
    : value;
}
export function requiresConfirmation(
  key: CmoBrandSectionKey,
  point: string,
  verified: readonly string[],
) {
  return (
    !verified.includes(point.trim()) &&
    (verified.length > 0 || restricted.has(key) || sensitive.test(point))
  );
}

export function writerEvidence(
  brain: BrandBrain,
  bySection: ReadonlyMap<CmoBrandSectionKey, string[]>,
): BrandBrain {
  const confirmed = new Set([...bySection.values()].flat());
  // Essentials, voice samples and reveal fields are model-editable too. Apply
  // the same exact-wording gate before either writer representation clips them.
  // Keep Core's human corrections intact; the save path owns those fields.
  function clean<T>(value: T): T {
    if (typeof value === "string") return writerText(value, confirmed) as T;
    if (Array.isArray(value))
      return value.map(clean).filter((item) => item !== "") as T;
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          key === "fix" || key === "questions" || key === "ownerVerified"
            ? item
            : clean(item),
        ]),
      ) as T;
    return value;
  }
  brain = clean(brain);
  const profile = { ...brain.profile };
  for (const key of CMO_BRAND_SECTION_KEYS) {
    const section = profile[key];
    if (!section) continue;
    const verified = bySection.get(key) ?? [];
    const allowed = (point: string) =>
      !requiresConfirmation(key, point, verified);
    const findings = (section.findings ?? []).filter((row) =>
      allowed(row.point),
    );
    const answer =
      section.answer && allowed(section.answer)
        ? section.answer
        : (verified[0] ?? "");
    if (!answer && !findings.length) {
      delete profile[key];
      continue;
    }
    profile[key] = {
      ...section,
      findings,
      answer,
      headline:
        section.headline && allowed(section.headline)
          ? section.headline
          : undefined,
    };
  }
  const prices = bySection.get("pricing") ?? [];
  return {
    ...brain,
    profile,
    offers: brain.offers?.map((offer) => ({
      ...offer,
      price: prices.includes(offer.price) ? offer.price : "",
    })),
  };
}
