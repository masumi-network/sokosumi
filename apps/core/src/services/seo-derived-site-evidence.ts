import type { Prisma, ProjectSeoObservation } from "@sokosumi/database";

import { getEnv } from "@/config/env";
import { serializableTransaction } from "@/lib/db/transaction";
import { recordCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { seoPageComparisonKey as key } from "@/lib/seo/related-page-selection";
import {
  SEO_DERIVED_INPUT_SCHEMA,
  SEO_DERIVED_MAX_EARLIER_READINGS,
  type SeoDerivedSiteEvidenceInput,
  type SeoDerivedSiteEvidenceTarget,
  SITE_EVIDENCE_FEED,
} from "@/schemas/seo-derived.schema";
import {
  SEO_DECLINE_DATES,
  storedSiteEvidenceSchema,
} from "@/schemas/seo-site-evidence.schema";
import {
  cohort,
  sameScope,
  siteEvidenceReceipt,
  sources,
  targetFacts,
} from "./project-seo-site-evidence";
import { AUDIT_DISCOVERY_INPUT_BUDGET } from "./seo-derived-audit-discovery";
import { queueSeoDerivation } from "./seo-derived-claims";

/** Earlier readings read per page of history: enough to find the newest same-sample ones among other samples. */
const HISTORY_ROWS = 200;
/** Pages of HISTORY_ROWS read at most while fewer than HISTORY_ROWS same-sample readings are found. */
const HISTORY_PAGES = 5;

const inputBytes = (input: SeoDerivedSiteEvidenceInput) =>
  Buffer.byteLength(JSON.stringify(input), "utf8");

/**
 * Fits the input under the claim's size budget (seo-bot SPEC V427). First each
 * target keeps the last earlier reading of its newest UTC days, which is all
 * the rules read. Then targets lose their earlier readings, last target first;
 * those get no trend.
 */
export function trimSiteEvidenceInput(
  input: SeoDerivedSiteEvidenceInput,
  budget = AUDIT_DISCOVERY_INPUT_BUDGET,
): SeoDerivedSiteEvidenceInput {
  if (inputBytes(input) <= budget) return input;
  const targets = input.targets.map((target) => {
    if (!target.earlier) return target;
    const byDay = new Map<string, (typeof target.earlier)[number]>();
    for (const reading of target.earlier)
      byDay.set(reading.at.slice(0, 10), reading);
    return {
      ...target,
      earlier: [...byDay.values()].slice(-SEO_DECLINE_DATES),
    };
  });
  const trimmed = { ...input, targets };
  for (let index = targets.length - 1; index >= 0; index -= 1) {
    if (inputBytes(trimmed) <= budget) break;
    const { earlier: _, ...target } = targets[index]!;
    targets[index] = target;
  }
  return trimmed;
}

/**
 * At most the worker's limit of earlier readings, oldest first. The last reading of each of the newest UTC days the
 * decline rule reads stays, so many readings on one day cannot push out the day before it; the newest others fill up.
 */
function capReadings<T extends { at: string }>(readings: T[]): T[] {
  if (readings.length <= SEO_DERIVED_MAX_EARLIER_READINGS) return readings;
  const lastOfDay = new Map<string, number>();
  readings.forEach((reading, index) =>
    lastOfDay.set(reading.at.slice(0, 10), index),
  );
  const keep = new Set([...lastOfDay.values()].slice(-SEO_DECLINE_DATES));
  for (
    let index = readings.length - 1;
    index >= 0 && keep.size < SEO_DERIVED_MAX_EARLIER_READINGS;
    index -= 1
  )
    keep.add(index);
  return readings.filter((_, index) => keep.has(index));
}

/**
 * The worker's input for one stored site evidence: each target's links, the
 * audit's HTTP read, Google's answer from the Task's URL Inspection, and the
 * target's donors in earlier complete readings of the same page sample.
 */
export async function siteEvidenceDerivedInput(
  client: Prisma.TransactionClient,
  derivationId: string,
  row: ProjectSeoObservation,
): Promise<SeoDerivedSiteEvidenceInput | null> {
  const parsed = storedSiteEvidenceSchema.safeParse(row.payload);
  if (!parsed.success || !row.sourceTaskId || !row.ownerId) return null;
  const { auditPageUrl, targetUrls, evidence } = parsed.data;
  const where = {
    ownerId: row.ownerId,
    projectId: row.projectId,
    auditId: row.auditId,
    scopeVersion: row.scopeVersion,
    visibility: "PRIVATE",
  } satisfies Prisma.ProjectSeoObservationWhereInput;
  const order = [
    { observedAt: "desc" },
    { createdAt: "desc" },
    { id: "desc" },
  ] satisfies Prisma.ProjectSeoObservationOrderByWithRelationInput[];
  const sampled = evidence.complete && evidence.sampledPages.length > 0;
  // Sequential: an interactive transaction client runs one query at a time.
  const receiptRow = await client.projectSeoObservation.findFirst({
    where: {
      ...where,
      kind: "index_inspection",
      source: "search_console",
      sourceTaskId: row.sourceTaskId,
    },
    orderBy: order,
  });
  const sample = cohort(evidence.sampledPages);
  const sameSample = (past: ProjectSeoObservation) => {
    const data = storedSiteEvidenceSchema.safeParse(past.payload).data;
    return data?.evidence.complete &&
      data.evidence.sampledPages.length &&
      data.auditPageUrl === auditPageUrl &&
      sameScope(past, row) &&
      cohort(data.evidence.sampledPages) === sample
      ? [
          {
            at: past.observedAt.toISOString(),
            targets: new Set(data.targetUrls.map(key)),
            evidence: data.evidence,
          },
        ]
      : [];
  };
  // Newest first, page by page, so newer readings of other samples cannot fill the limit. The sample is compared by
  // page keys here, not in the query, so a sampled URL spelled another way still matches.
  const found: ReturnType<typeof sameSample> = [];
  let cursor: string | undefined;
  for (
    let page = 0;
    sampled && page < HISTORY_PAGES && found.length < HISTORY_ROWS;
    page += 1
  ) {
    const rows = await client.projectSeoObservation.findMany({
      where: {
        ...where,
        kind: "site_evidence",
        source: "seo_worker",
        observedAt: { lt: row.observedAt },
        AND: [
          { payload: { path: ["auditPageUrl"], equals: auditPageUrl } },
          { payload: { path: ["evidence", "complete"], equals: true } },
        ],
      },
      orderBy: order,
      take: HISTORY_ROWS,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    found.push(...rows.flatMap(sameSample));
    if (rows.length < HISTORY_ROWS) break;
    cursor = rows.at(-1)?.id;
  }
  const earlier = found.slice(0, HISTORY_ROWS).reverse();
  const receipt = siteEvidenceReceipt(
    row,
    receiptRow ?? undefined,
    auditPageUrl,
  );
  const targets = targetUrls.map((targetUrl): SeoDerivedSiteEvidenceTarget => {
    // Only readings that listed the target: one that did not says nothing about its donors.
    const readings = capReadings(
      earlier.filter((reading) => reading.targets.has(key(targetUrl))),
    );
    return {
      targetUrl,
      ...targetFacts(evidence, receipt, targetUrl),
      ...(readings.length && {
        earlier: readings.map((reading) => ({
          at: reading.at,
          donorUrls: sources(reading.evidence, targetUrl).donorUrls,
        })),
      }),
    };
  });
  const input = trimSiteEvidenceInput({
    schema: SEO_DERIVED_INPUT_SCHEMA,
    feed: SITE_EVIDENCE_FEED,
    derivationId,
    observedAt: row.observedAt.toISOString(),
    complete: evidence.complete,
    sampledPages: evidence.sampledPages,
    targets,
  });
  // Without any earlier reading the targets' own URLs can still exceed the budget; the worker would refuse it.
  if (inputBytes(input) > AUDIT_DISCOVERY_INPUT_BUDGET) {
    recordCoreWarning(
      { operation: "seo_derived_queue", observationId: row.id },
      {
        message: "Site evidence is too large for seo-bot",
        why: "Its input exceeds the claim's size budget even without earlier readings.",
      },
      { bytes: inputBytes(input), budget: AUDIT_DISCOVERY_INPUT_BUDGET },
    );
    return null;
  }
  return input;
}

/**
 * Queues seo-bot's status of each target of a stored site evidence, or queues
 * it again when its input changed: the Task's URL Inspection arrives after the
 * evidence.
 */
export async function queueSiteEvidenceDerivation(
  client: Prisma.TransactionClient,
  row: ProjectSeoObservation | null,
) {
  if (
    !getEnv().SEO_DERIVED_DISPATCH_ENABLED ||
    !row ||
    row.kind !== "site_evidence" ||
    row.source !== "seo_worker" ||
    row.visibility !== "PRIVATE"
  )
    return;
  // An unreadable evidence fails the row at once, as any input the worker would refuse.
  // A placeholder of a uuid's length, so the trim measures the input as sent.
  const build = await siteEvidenceDerivedInput(
    client,
    "00000000-0000-0000-0000-000000000000",
    row,
  );
  await queueSeoDerivation(client, row.id, SITE_EVIDENCE_FEED, (id) =>
    build ? { ...build, derivationId: id } : null,
  );
}

/**
 * Queues a saved site evidence once the transaction that saved it committed,
 * so its history read stays out of that transaction. Its own serializable
 * transaction retries a concurrent queue of the same evidence on fresh rows.
 * A failure is logged and the save stands: the Task's URL Inspection queues
 * the evidence again, and reads show Core's own compute meanwhile.
 */
export async function queueSavedSiteEvidenceDerivation(
  where: Prisma.ProjectSeoObservationWhereUniqueInput,
) {
  if (!getEnv().SEO_DERIVED_DISPATCH_ENABLED) return;
  try {
    await serializableTransaction(
      async (tx) =>
        queueSiteEvidenceDerivation(
          tx,
          await tx.projectSeoObservation.findUnique({ where }),
        ),
      "The site evidence derivation changed. Please retry.",
    );
  } catch (error) {
    recordCoreWarning(
      { operation: "seo_derived_queue" },
      {
        message: "Could not queue seo-bot's site evidence",
        why: "The evidence is saved, but its derivation was not queued.",
      },
      { failure: messageSafeErrorFields(error) },
    );
  }
}
