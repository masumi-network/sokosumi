import type { Prisma } from "@sokosumi/database";

import { getEnv } from "@/config/env";
import prisma from "@/lib/db/prisma";
import {
  type AuditDiscoveryRead,
  readAuditPropertyEvidence,
} from "@/lib/seo/audit-page-discovery";
import type { SeoActor } from "@/schemas/project-seo.schema";
import {
  AUDIT_DISCOVERY_FEED,
  SEO_DERIVED_INPUT_MAX_BYTES,
  SEO_DERIVED_INPUT_SCHEMA,
  type SeoDerivedAuditDiscoveryInput,
} from "@/schemas/seo-derived.schema";
import { seoOwnerWhere } from "./project-seo-store";
import {
  queueSeoDerivation,
  SEO_DERIVED_MAX_CLAIMS,
} from "./seo-derived-claims";

/** A Vercel Function's response body stops at 4.5 MB; Core answers the claim from one. */
const RESPONSE_MAX_BYTES = 4_000_000;
/** The claim reply's envelope and other fields: the input stays this far below both read limits. */
export const AUDIT_DISCOVERY_INPUT_BUDGET =
  Math.min(SEO_DERIVED_INPUT_MAX_BYTES, RESPONSE_MAX_BYTES) - 16_384;

/**
 * Whether seo-bot screens this audit's pages (masumi-network/seo-bot#681), and
 * whether its derivation waits for a result, so Core does not read Google for
 * it again. Undefined while the dispatch is off or the audit asks for no
 * discovery: Core then screens the pages itself.
 */
export async function auditDiscoveryDerivation(
  actor: SeoActor,
  audit?: { taskId: string; pageDiscovery?: boolean },
) {
  if (!getEnv().SEO_DERIVED_DISPATCH_ENABLED || !audit?.pageDiscovery)
    return undefined;
  const row = await prisma.projectSeoDerivation.findFirst({
    where: {
      feed: AUDIT_DISCOVERY_FEED,
      // recordNativeSeoMetrics keeps one observation per audit Task under this key.
      observation: {
        ...seoOwnerWhere(actor),
        sourceKey: `audit-search-console:${audit.taskId}`,
      },
    },
    select: { state: true, attempts: true, claimedUntil: true },
  });
  return {
    // The last claim waits too while its lease runs.
    pending:
      row?.state === "pending" &&
      (row.attempts < SEO_DERIVED_MAX_CLAIMS ||
        (row.claimedUntil?.getTime() ?? 0) > Date.now()),
  };
}

type Evidence = Parameters<typeof readAuditPropertyEvidence>;

/**
 * One collection's audit property evidence. `discoveryRead` keeps the lists
 * the collection read for seo-bot, queued once the audit observation is written.
 */
export function auditPropertyEvidence(
  actor: SeoActor,
  audit?: { taskId: string; propertyTotals?: unknown; pageDiscovery?: boolean },
) {
  const evidence = {
    discoveryRead: undefined as AuditDiscoveryRead | undefined,
    async read(query: Evidence[0], read: Evidence[1], cached?: Evidence[4]) {
      const { discoveryRead, ...property } = await readAuditPropertyEvidence(
        query,
        read,
        !!audit?.propertyTotals,
        !!audit?.pageDiscovery,
        cached,
        await auditDiscoveryDerivation(actor, audit),
      );
      evidence.discoveryRead = discoveryRead;
      return property;
    },
  };
  return evidence;
}

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** The rows that stay when rows at the end, `excess` bytes of them at least, are dropped. */
function keepWithin<T>(rows: T[], excess: number) {
  let kept = rows.length;
  for (let dropped = 0; kept > 0 && dropped < excess; kept -= 1)
    dropped += bytes(rows[kept - 1]) + 1;
  return rows.slice(0, kept);
}

/**
 * The worker's input for one audit's discovery. Over the worker's read limit,
 * query rows go from the end first, then rows from the end of the longest
 * page list; each cut list says it is truncated.
 */
export function auditDiscoveryDerivedInput(
  derivationId: string,
  read: AuditDiscoveryRead,
  brandNames?: string[],
): SeoDerivedAuditDiscoveryInput {
  const input: SeoDerivedAuditDiscoveryInput = {
    schema: SEO_DERIVED_INPUT_SCHEMA,
    feed: AUDIT_DISCOVERY_FEED,
    derivationId,
    ...read,
    pages: { ...read.pages },
    ...(brandNames?.length && { brandNames }),
  };
  let excess = bytes(input) - AUDIT_DISCOVERY_INPUT_BUDGET;
  if (excess > 0 && input.queries?.rows.length) {
    input.queries = {
      rows: keepWithin(input.queries.rows, excess),
      truncated: true,
    };
    excess = bytes(input) - AUDIT_DISCOVERY_INPUT_BUDGET;
  }
  const lists = ["period", "recent", "previous"] as const;
  while (excess > 0) {
    const longest = lists
      .filter((key) => input.pages[key]?.rows.length)
      .sort(
        (a, b) =>
          (input.pages[b]?.rows.length ?? 0) -
          (input.pages[a]?.rows.length ?? 0),
      )[0];
    const list = longest && input.pages[longest];
    if (!list) break;
    input.pages[longest] = {
      rows: keepWithin(list.rows, excess),
      truncated: true,
    };
    excess = bytes(input) - AUDIT_DISCOVERY_INPUT_BUDGET;
  }
  return input;
}

/** Queues seo-bot's discovery of one audit observation from the lists Core just read. */
export async function queueAuditDiscoveryDerivation(
  client: Prisma.TransactionClient,
  observationId: string,
  read: AuditDiscoveryRead,
  brandNames?: string[],
) {
  if (!getEnv().SEO_DERIVED_DISPATCH_ENABLED) return;
  await queueSeoDerivation(client, observationId, AUDIT_DISCOVERY_FEED, (id) =>
    auditDiscoveryDerivedInput(id, read, brandNames),
  );
}
