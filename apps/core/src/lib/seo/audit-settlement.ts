import type { Prisma, Task, TaskStatus } from "@sokosumi/database";
import { seoMaxCredits } from "@sokosumi/utils";
import { z } from "zod";
import { conflict, unprocessableEntity } from "@/helpers/error";
import {
  seoCostPlusPriceSchema,
  seoCrawlNextPriceSchema,
  seoFullAuditCostDetailSchema,
  seoFullAuditCostSchema,
  seoFullAuditRecoverySchema,
  seoLightAuditPriceSchema,
} from "@/schemas/seo-audit-price.schema";
import { storedSeoAuditSearchConsoleSchema } from "@/schemas/seo-task-indexing.schema";
import { crawlStepCharged } from "@/services/project-seo-analysis-concurrency";

const MICRO_USD_PER_USD = 1_000_000n;
const CREDITS_PER_USD = 100n;
const PERCENT = 100n;

type Receipt = z.infer<typeof seoFullAuditCostSchema>;
type Price = {
  markets?: { countryCode: string; languageCode: string }[];
  marketMinimumCredits?: number;
  minimumCredits: number;
  markupPercent: number;
  maxCredits?: number;
};

/**
 * The analysis kinds that charge their costs plus a markup at completion, each with its own terms: a crawl
 * continuation cannot settle on a full audit's terms, nor the reverse.
 */
const COST_PLUS_TERMS: Partial<Record<string, z.ZodType<Price>>> = {
  audit_full: seoCostPlusPriceSchema,
  crawl_next: seoCrawlNextPriceSchema,
};

function costPlusTerms(kind: string, packet: ReturnType<typeof asPacket>) {
  if (kind === "audit_lite" && packet?.lightAudit === true)
    return seoLightAuditPriceSchema;
  return COST_PLUS_TERMS[kind];
}

/** Round once after adding all receipt categories and applying the markup. */
export function fullAuditCharge(cost: Receipt, terms: Price): number {
  const total =
    BigInt(cost.gatewayMicroUsd) +
    BigInt(cost.directModelMicroUsd) +
    BigInt(cost.dataForSeoMicroUsd) +
    BigInt(cost.otherApiMicroUsd);
  if (total > BigInt(Number.MAX_SAFE_INTEGER))
    throw unprocessableEntity(
      "The audit cost exceeds the supported receipt range",
    );
  const denominator = MICRO_USD_PER_USD * PERCENT;
  const numerator =
    total * CREDITS_PER_USD * (PERCENT + BigInt(terms.markupPercent));
  if (cost.version === 2 || terms.markets) {
    if (
      cost.version !== 2 ||
      !terms.markets ||
      terms.markets.length !== cost.markets.length ||
      terms.maxCredits !== undefined ||
      terms.marketMinimumCredits !== 500
    )
      throw unprocessableEntity(
        "Market receipts require matching approved countries",
      );
    let allocated = 0n,
      extra = 0;
    for (const [i, row] of cost.markets.entries()) {
      const approved = terms.markets[i];
      if (
        !approved ||
        row.countryCode !== approved.countryCode ||
        row.languageCode !== approved.languageCode
      )
        throw unprocessableEntity(
          "Market receipt differs from the approved list",
        );
      allocated += BigInt(row.microUsd);
      if (row.delivered)
        extra += Math.max(
          terms.marketMinimumCredits,
          Number((BigInt(row.microUsd) * 150n + 999999n) / 1000000n),
        );
    }
    if (allocated > BigInt(cost.dataForSeoMicroUsd))
      throw unprocessableEntity(
        "Market costs exceed ranking provider receipts",
      );
    return (
      extra +
      Math.max(
        terms.minimumCredits,
        Number(((total - allocated) * 150n + 999999n) / 1000000n),
      )
    );
  }
  const credits = Math.max(
    terms.minimumCredits,
    Number((numerator + denominator - 1n) / denominator),
  );
  return terms.maxCredits === undefined
    ? credits
    : Math.min(terms.maxCredits, credits);
}

type BillingTask = Pick<
  Task,
  | "id"
  | "ownerId"
  | "workspaceId"
  | "organizationId"
  | "projectId"
  | "assigneeId"
>;

export function fullAuditBillingContext(task: BillingTask) {
  return {
    ownerId: task.ownerId,
    workspaceId: task.workspaceId,
    organizationId: task.organizationId,
    projectId: task.projectId,
    coworkerId: task.assigneeId,
  };
}

interface AuditPayment {
  status?: TaskStatus;
  credits?: number | null;
  masumiPayment?: unknown;
  fullAuditCost?: Receipt;
  fullAuditCostDetail?: unknown;
  fullAuditRecovery?: unknown;
}

function asPacket(request: Prisma.JsonValue | undefined) {
  return request && typeof request === "object" && !Array.isArray(request)
    ? request
    : null;
}

export function requireFullAuditBillingContext(
  task: BillingTask,
  request: Prisma.JsonValue | undefined,
) {
  const approved = asPacket(request)?.fullAuditBillingContext;
  if (
    !approved ||
    typeof approved !== "object" ||
    Array.isArray(approved) ||
    Object.entries(fullAuditBillingContext(task)).some(
      ([key, value]) => approved[key] !== value,
    )
  )
    throw conflict(
      "The Task no longer has its approved billing owner, workspace, project or coworker",
    );
}

/** A focused check frozen with zero provider calls is free: Core approved no spend for it. */
function hasNoProviderBudget(packet: object | null): boolean {
  const budget = packet && "budget" in packet ? packet.budget : null;
  return (
    typeof budget === "object" &&
    budget !== null &&
    "maxProviderCalls" in budget &&
    typeof budget.maxProviderCalls === "number" &&
    seoMaxCredits({
      kind: "focused",
      providerCalls: budget.maxProviderCalls,
    }) === 0
  );
}

export const CRAWL_STEP_CHARGED_COMMENT =
  "This crawl continuation was already completed in another task. No credits were charged.";
/** `prepareAuditSettlement` answers this when another Task already charged the crawl step. */
export const crawlStepAlreadyCharged = Symbol("crawlStepAlreadyCharged");

/**
 * The statuses that end a Task without a charge: a settlement in one charges nothing, so a crawl step refused and
 * ended FAILED never charges later. An owner may move a running Task to another status, and its worker still settles.
 */
const NON_SETTLING_TERMINAL_STATUSES: readonly TaskStatus[] = [
  "FAILED",
  "CANCELED",
];

/** Validate the worker's event against the original approval before any ledger mutation. */
export async function prepareAuditSettlement(
  tx: Prisma.TransactionClient,
  task: BillingTask & Pick<Task, "status">,
  body: AuditPayment,
  boundWorker: boolean,
  onApprovedCompletion?: () => void,
  onSeoAnalysis?: () => void,
  recoveryWorker = boundWorker,
) {
  if (
    !body.fullAuditCost &&
    body.status !== "COMPLETED" &&
    !body.credits &&
    !body.masumiPayment
  )
    return;
  const analysis = await tx.projectSeoAnalysis.findUnique({
    where: { taskId: task.id },
    select: {
      id: true,
      kind: true,
      request: true,
      auditId: true,
      projectId: true,
    },
  });
  if (analysis) onSeoAnalysis?.();
  const request = analysis?.request;
  if (
    body.status === "COMPLETED" &&
    analysis?.kind === "audit_full" &&
    storedSeoAuditSearchConsoleSchema.safeParse(request).data
      ?.searchConsoleAccess
  )
    onApprovedCompletion?.();
  const packet = asPacket(request);
  const recovery =
    recoveryWorker && body.status === "COMPLETED"
      ? seoFullAuditRecoverySchema.safeParse(body.fullAuditRecovery).data
      : undefined;
  const price = packet?.price;
  const termsSchema = analysis
    ? costPlusTerms(analysis.kind, packet)
    : undefined;
  if (
    packet?.lightAudit === true &&
    (analysis?.kind !== "audit_lite" ||
      !seoLightAuditPriceSchema.safeParse(price).success)
  )
    throw unprocessableEntity("The Light audit has no approved price");
  if (
    analysis &&
    !termsSchema &&
    (body.credits || body.masumiPayment) &&
    hasNoProviderBudget(packet)
  )
    throw unprocessableEntity("A check with no provider budget cannot charge");
  if (
    !analysis ||
    !termsSchema ||
    !price ||
    typeof price !== "object" ||
    Array.isArray(price) ||
    price.kind !== "cost_plus"
  ) {
    if (body.fullAuditCost)
      throw unprocessableEntity("This Task has no approved full-audit price");
    if (
      analysis?.kind === "audit_full" &&
      packet &&
      typeof price === "object" &&
      price !== null &&
      !Array.isArray(price) &&
      price.kind === "fixed" &&
      recovery &&
      packet.fullAuditRecovery === undefined
    ) {
      return (status: TaskStatus | null) =>
        status === "COMPLETED"
          ? tx.projectSeoAnalysis.update({
              where: { id: analysis.id },
              data: {
                request: {
                  ...packet,
                  fullAuditRecovery: recovery,
                } as Prisma.InputJsonObject,
              },
            })
          : undefined;
    }
    return;
  }
  if (packet?.fullAuditCost !== undefined) {
    if (
      body.status === "COMPLETED" &&
      !body.credits &&
      !body.masumiPayment &&
      !body.fullAuditCost
    )
      return;
    throw conflict(
      packet.lightAudit === true
        ? "This Light audit has already been charged"
        : "This full audit has already been charged",
    );
  }
  if (
    packet.lightAudit === true &&
    task.status !== "RUNNING" &&
    !(
      task.status === "CREDITS_TOPPED_UP" &&
      packet.pendingFullAuditCost !== undefined
    )
  )
    throw unprocessableEntity("Only an active Light audit can be charged");
  if (NON_SETTLING_TERMINAL_STATUSES.includes(task.status))
    throw conflict("An ended Task cannot be charged");
  // Under the transaction's Serializable isolation, two siblings that settle at once cannot both read no receipt.
  if (
    analysis.kind === "crawl_next" &&
    typeof packet.continues === "string" &&
    (await crawlStepCharged(tx, analysis, packet.continues))
  ) {
    if (boundWorker) return crawlStepAlreadyCharged;
    throw conflict(
      "Another crawl of these next pages has already been charged for them",
    );
  }
  requireFullAuditBillingContext(task, request);
  const terms = termsSchema.safeParse(price);
  if (
    !terms.success ||
    !boundWorker ||
    body.status !== "COMPLETED" ||
    body.masumiPayment ||
    !body.fullAuditCost
  )
    throw unprocessableEntity(
      packet.lightAudit === true
        ? "The assigned worker must settle a completed Light audit with its cost receipts"
        : "The assigned worker must settle a completed full audit with its cost receipts",
    );
  if (body.credits !== fullAuditCharge(body.fullAuditCost, terms.data))
    throw unprocessableEntity(
      packet.lightAudit === true
        ? "The Light audit charge does not match the cost receipts and approved terms"
        : "The full-audit charge does not match the cost receipts and approved terms",
    );
  const receipt = body.fullAuditCost;
  if (packet.pendingFullAuditCost !== undefined) {
    const previous = seoFullAuditCostSchema.safeParse(
      packet.pendingFullAuditCost,
    );
    if (
      !previous.success ||
      JSON.stringify(previous.data) !== JSON.stringify(receipt)
    )
      throw conflict(
        "The cost receipt changed after the first settlement attempt",
      );
  }
  return (status: TaskStatus | null) => {
    if (status !== "COMPLETED" && status !== "OUT_OF_CREDITS") return;
    const { pendingFullAuditCost: _pending, ...original } = packet;
    const field =
      status === "COMPLETED" ? "fullAuditCost" : "pendingFullAuditCost";
    // Display only: the first valid detail wins, and an invalid one is dropped.
    const detail =
      original.fullAuditCostDetail === undefined
        ? seoFullAuditCostDetailSchema.safeParse(body.fullAuditCostDetail).data
        : undefined;
    const recoveryDetail =
      original.fullAuditRecovery === undefined ? recovery : undefined;
    return tx.projectSeoAnalysis.update({
      where: { id: analysis.id },
      data: {
        request: {
          ...original,
          [field]: receipt,
          ...(field === "fullAuditCost" && {
            fullAuditChargedAt:
              original.fullAuditChargedAt ?? new Date().toISOString(),
          }),
          ...(detail && { fullAuditCostDetail: detail }),
          ...(recoveryDetail && { fullAuditRecovery: recoveryDetail }),
        } as Prisma.InputJsonObject,
      },
    });
  };
}

/**
 * A full audit already accounts for all attributable vendor costs at completion,
 * and a focused check frozen with no provider budget may not spend at all.
 */
export async function requireSeparateAuditPurchaseAllowed(
  tx: Prisma.TransactionClient,
  taskId: string,
) {
  const analysis = await tx.projectSeoAnalysis.findUnique({
    where: { taskId },
    select: { kind: true, request: true },
  });
  if (!analysis) return;
  const packet = asPacket(analysis.request);
  const price = packet?.price;
  if (
    packet?.lightAudit === true ||
    (costPlusTerms(analysis.kind, packet) &&
      price &&
      typeof price === "object" &&
      !Array.isArray(price) &&
      price.kind === "cost_plus")
  )
    throw unprocessableEntity(
      packet?.lightAudit === true
        ? "A Light audit charges once at completion and cannot make a separate Task purchase"
        : "A full audit charges once at completion and cannot make a separate Task purchase",
    );
  if (!costPlusTerms(analysis.kind, packet) && hasNoProviderBudget(packet))
    throw unprocessableEntity(
      "A check with no provider budget cannot make a Task purchase",
    );
}
