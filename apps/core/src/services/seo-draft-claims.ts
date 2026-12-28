import type { z } from "zod";
import { unprocessableEntity } from "@/helpers/error";
import { draftPacket } from "@/schemas/seo-draft.schema";

function invalid(): never {
  throw unprocessableEntity(
    "Draft evidence is unavailable or permission is invalid",
  );
}
function normalized(value: string) {
  // Bound non-starters before Unicode normalization, as on packet creation.
  if (/[\p{M}\uFF9E\uFF9F]{31}/u.test(value)) invalid();
  return value.normalize("NFC").replace(/\s+/gu, " ").trim();
}

type Packet = z.infer<typeof draftPacket>;
function permits(packet: Packet, claim: Packet["claims"][number]) {
  if (claim.publisherOrigin) return false;
  let supported = false;
  for (const link of claim.evidence) {
    if (link.applicability === "mismatch") continue;
    if (
      link.applicability !== "applies" ||
      link.relation !== "supports" ||
      Date.parse(link.review.reviewedAt) > Date.parse(packet.createdAt)
    )
      return false;
    const o = packet.observations.find((row) => row.id === link.observationId);
    const source = packet.sources.find((row) => row.id === o?.sourceId);
    const work = source?.firstHand;
    if (
      !o ||
      source?.kind !== "first_hand" ||
      source.coverage.state === "unavailable" ||
      !work?.publicationPermission ||
      work.state !== "completed" ||
      !work.collectedAt ||
      !work.result ||
      !work.inputs.length ||
      !work.outputs.length ||
      Date.parse(work.collectedAt) > Date.parse(packet.createdAt) ||
      Date.parse(source.capturedAt) > Date.parse(packet.createdAt)
    )
      return false;
    const a = source.scope,
      b = claim.scope;
    if (
      a.product !== b.product ||
      a.version !== b.version ||
      a.market !== b.market ||
      a.population !== b.population ||
      JSON.stringify([...a.conditions].sort()) !==
        JSON.stringify([...b.conditions].sort())
    )
      return false;
    if (
      o.policy === "exact"
        ? !source.text.includes(o.quote)
        : !normalized(source.text).includes(normalized(o.quote))
    )
      return false;
    supported = true;
  }
  return supported;
}

export function eligibleDraftClaims(raw: unknown, page: string, now: number) {
  const packet = draftPacket.safeParse(raw).data;
  if (!packet) invalid();
  const created = Date.parse(packet.createdAt),
    consent = Date.parse(packet.draftUse.agreedAt),
    expires = Date.parse(packet.permission.retainUntil);
  if (
    Date.parse(packet.permission.agreedAt) > consent ||
    consent > created ||
    created > now ||
    expires <= now ||
    new URL(packet.draftUse.siteUrl).origin !== new URL(page).origin
  )
    invalid();
  for (const group of [packet.claims, packet.sources, packet.observations]) {
    if (new Set(group.map((row) => row.id)).size !== group.length) invalid();
  }
  const claims = packet.claims
    .filter((c) => permits(packet, c))
    .map(({ id, proposition, scope }) => ({ id, proposition, scope }));
  return { claims, expires };
}
