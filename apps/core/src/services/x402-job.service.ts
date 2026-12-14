import * as Sentry from "@sentry/node";
import {
  AgentEntryType,
  AgentJobStatus,
  PricingType,
  type Prisma,
} from "@sokosumi/database";
import {
  type JobWithListSummaryRelations,
  jobListSummaryInclude,
} from "@sokosumi/database/types/job";
import { isX402PaymentIdentifierAdvertised } from "@sokosumi/masumi/schemas";
import { convertCentsToCredits, convertCreditsToCents } from "@sokosumi/utils";
import { waitUntil } from "@vercel/functions";
import { v7 as uuidv7 } from "uuid";

import { masumiClients } from "@/clients/masumi";
import { openrouterClient } from "@/clients/openrouter.client";
import { notifyLowBalanceAfterCharge } from "@/helpers/billing-notifications";
import { isRestrictedThirdPartyCoworker } from "@/helpers/coworker-credit-safety";
import { resolveBillingWorkspaceId } from "@/helpers/coworker-grants";
import {
  assertCoworkerGrantActiveForSpend,
  type CoworkerSpendGuardContext,
  preflightCoworkerSpendGuard,
} from "@/helpers/coworker-spend-guard";
import {
  badGateway,
  badRequest,
  conflict,
  internalServerError,
  notFound,
  unprocessableEntity,
} from "@/helpers/error";
import { type JobOwnerContext, loadJobSharedRelations } from "@/helpers/job";
import {
  createX402Job,
  writeJobOnNetwork,
  type X402NewJob,
} from "@/helpers/job-write";
import { requireMainnetMasumiPayment } from "@/helpers/mainnet-masumi-payment";
import type { WorkCreator } from "@/helpers/work-creator";
import { buildX402AgentPricingListing } from "@/helpers/x402-agent-listing";
import { verifyX402DemandAgainstAgentSources } from "@/helpers/x402-payment-verify";
import { calculateCentsFromX402Amount } from "@/helpers/x402-pricing";
import {
  findListedX402Agent,
  requireRates,
  x402ReadySources,
} from "@/lib/agent-catalog/availability";
import {
  findX402ReadySource,
  x402ChainNetwork,
} from "@/lib/agent-catalog/x402";
import { chargesCredits } from "@/lib/credits/policy";
import {
  type NetworkScope,
  networkUsesSharedSchema,
  type SharedDb,
  sharedTxAsNetworkDb,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import type { Network } from "@/lib/network";
import type { BilledParty } from "@/middleware/network-scope";
import type { CreateX402JobRequest } from "@/schemas/x402-job.schema";
import {
  normalizeWithSourcesOrThrow,
  TASK_X402_SIGN_REQUEST_TIMEOUT_MS,
} from "@/services/task-x402-payment.replay";
import {
  narrowOrThrow,
  sourceRequirementForEntry,
} from "@/services/task-x402-payment.replay-demand";
import { admitHire } from "@/services/x402-job.admission";
import {
  lockAndCheckPayer,
  preflightPayer,
  type X402Payer,
} from "@/services/x402-job.payer";
import {
  buildResourceUrl,
  fetchPaymentRequired,
  normalizeResourceUrl,
  replayWithPayment,
  type X402ResourceCall,
} from "@/services/x402-job.resource";
import { recordReplay } from "@/services/x402-job.terminal";
import { verifySignedX402 } from "@/services/x402-signed-verify";

/**
 * Hires a listed x402 agent as a Job. Core fetches the resource's 402,
 * verifies it against the registry, signs through the payment node, debits
 * the payer and creates the Job in one transaction, then replays the call
 * with the signed header and records the answer on the Job.
 *
 * No refunds: every failure before the debit charges nothing and creates no
 * Job. After the debit the charge stands, and a failed replay is a FAILED
 * Job. The signed header is never stored, logged or returned.
 */

/** Only v2 demands are paid; v1 has no trusted domain binding here. */
const SUPPORTED_X402_VERSION = 2;
const SUPPORTED_X402_SCHEME = "exact";
/** The smallest charge a hire can make: the balance floor before any call. */
const MIN_HIRE_CENTS = 1n;

export interface HireX402JobInput {
  /** The Mainnet catalog: x402 agents and buy-side readiness. */
  catalogScope: NetworkScope;
  agentId: string;
  request: CreateX402JobRequest;
  owner: JobOwnerContext;
  creator: WorkCreator;
  taskId: string | null;
  /** Scopes the caller's key to the payer: `task:<id>`, `org:<id>`, `user:<id>`. */
  keyScope: string;
  paymentScope: (
    payloadNetwork: Network | undefined,
    billed: BilledParty,
    db: SharedDb,
  ) => Promise<NetworkScope>;
  /**
   * Optional check run only for fresh hires (after idempotent replay lookup),
   * before contacting the external resource or charging credits.
   */
  preflightFreshHire?: () => Promise<void> | void;
  /** Optional Phase 2 Spend Guard context for third-party coworker x402 hires. */
  coworkerSpendGuard?: CoworkerSpendGuardContext;
  /**
   * Repeats the caller's access check inside each serializable transaction
   * and returns the payer it reads now. A payer other than `owner` is a 409.
   */
  authorize?: (tx: Prisma.TransactionClient) => Promise<JobOwnerContext>;
}

export interface HireX402JobResult {
  created: boolean;
  job: JobWithListSummaryRelations;
  network: Network;
  /** The 402 price in credits. On a repeat: the stored charge. */
  quotedCredits: number;
  chargedCredits: number;
  /** The paid call's status and Content-Type; null on a repeat or no answer. */
  httpStatus: number | null;
  contentType: string | null;
  /** What the Job stores as its result. */
  result: string | null;
}

/** A repeat answers with what the Job stores; the call is not made again. */
function repeatResult(
  job: JobWithListSummaryRelations,
  network: Network,
): HireX402JobResult {
  const charged = job.transaction ? -job.transaction.amount : 0n;
  const credits = convertCentsToCredits(charged > 0n ? charged : 0n);
  return {
    created: false,
    job,
    network,
    quotedCredits: credits,
    chargedCredits: credits,
    httpStatus: null,
    contentType: null,
    result: job.events.at(0)?.result ?? null,
  };
}

/** The Job a key already created, on either database layout. */
async function readX402Job(
  scope: NetworkScope,
  x402IdempotencyKey: string,
): Promise<JobWithListSummaryRelations | null> {
  const { networkDb, sharedDb } = scope;
  const where = { x402IdempotencyKey };
  if (networkUsesSharedSchema()) {
    return await networkDb.job.findUnique({
      where,
      include: jobListSummaryInclude,
    });
  }
  const job = await networkDb.job.findUnique({
    where,
    include: {
      events: jobListSummaryInclude.events,
      transaction: jobListSummaryInclude.transaction,
      purchase: jobListSummaryInclude.purchase,
    },
  });
  if (!job) return null;
  const [withShared] = await loadJobSharedRelations(sharedDb, [job]);
  return withShared ?? null;
}

function existingJobOrConflict(
  job: JobWithListSummaryRelations,
  agentId: string,
): JobWithListSummaryRelations {
  if (job.agentId !== agentId) {
    throw conflict(
      "This idempotencyKey already hired a different agent. Use a new key.",
      { kind: "x402_job_key_reused" },
    );
  }
  return job;
}

/**
 * The payment sources that may pay for `resource`: the sources registered for
 * it, else the agent-wide sources (no resource) when the resource is on the
 * origin of the agent's discovery document. An x402 discovery lists many
 * resources, and the registry stores one source for all of them. The 402's
 * payTo and network are still matched against these sources before signing.
 */
function sourcesForResource<T extends { resource: string | null }>(
  agent: {
    type: AgentEntryType;
    x402ResourcesUrl: string | null;
    openApiSpecUrl: string | null;
    paymentSources: readonly T[];
  },
  resource: string,
): T[] {
  const pinned = agent.paymentSources.filter(
    (source) =>
      source.resource !== null &&
      normalizeResourceUrl(source.resource) === resource,
  );
  if (pinned.length > 0) return pinned;
  const discoveryUrl =
    agent.type === AgentEntryType.X402
      ? agent.x402ResourcesUrl
      : agent.type === AgentEntryType.OPEN_API
        ? agent.openApiSpecUrl
        : null;
  // The listing gate validates the trimmed URL; the column is stored verbatim.
  const discoveryOrigin = URL.parse(discoveryUrl?.trim() ?? "")?.origin;
  if (discoveryOrigin !== new URL(resource).origin) return [];
  return agent.paymentSources.filter((source) => source.resource === null);
}

export async function hireX402Job(
  input: HireX402JobInput,
): Promise<HireX402JobResult> {
  const { agentId, request, owner } = input;
  const idempotencyKey = `${input.keyScope}:${request.idempotencyKey}`;
  const billed = {
    userId: owner.ownerId,
    organizationId: owner.organizationId,
  };

  // 1. A repeated key returns its Job and charges nothing.
  const existing = await readX402Job(input.catalogScope, idempotencyKey);
  if (existing) {
    return repeatResult(
      existingJobOrConflict(existing, agentId),
      input.catalogScope.network,
    );
  }
  // Refuse paused, revoked, expired, or spendPolicy=NONE third-party coworkers
  // BEFORE admission so a blocked coworker cannot burn the payer's shared x402
  // rate-limit quota or probe external resources.
  let coworkerConcurrencyKey: string | undefined;
  let coworkerBillingWorkspaceId: string | undefined;
  if (
    input.coworkerSpendGuard &&
    isRestrictedThirdPartyCoworker(
      input.coworkerSpendGuard.authContext,
      input.catalogScope.network,
    )
  ) {
    coworkerBillingWorkspaceId = await resolveBillingWorkspaceId({
      ownerId: owner.ownerId,
      organizationId: owner.organizationId,
      fallbackWorkspaceId: input.coworkerSpendGuard.workspaceId,
    });
    await assertCoworkerGrantActiveForSpend({
      authContext: input.coworkerSpendGuard.authContext,
      workspaceId: input.coworkerSpendGuard.workspaceId,
      billingWorkspaceId: coworkerBillingWorkspaceId,
      network: input.catalogScope.network,
    });
    coworkerConcurrencyKey = `${input.coworkerSpendGuard.authContext.coworkerId}:${coworkerBillingWorkspaceId}`;
  }
  const release = await admitHire(
    billed,
    coworkerConcurrencyKey ? { coworkerConcurrencyKey } : undefined,
  );
  try {
    return await hireAdmitted(input, idempotencyKey, billed);
  } finally {
    release();
  }
}

async function hireAdmitted(
  input: HireX402JobInput,
  idempotencyKey: string,
  billed: BilledParty,
): Promise<HireX402JobResult> {
  const { catalogScope, agentId, request, owner } = input;
  await input.preflightFreshHire?.();

  // 2. The agent, its listing gates and the requested resource.
  const resource = normalizeResourceUrl(request.resource);
  if (!resource) {
    throw unprocessableEntity(
      "resource must be an https URL without credentials. Nothing was charged.",
    );
  }
  const projectId = request.projectId ?? null;
  if (projectId !== null) {
    const project = await prisma.project.findFirst({
      where: { id: projectId, workspaceId: owner.workspaceId },
      select: { id: true },
    });
    if (!project) throw notFound("Project not found");
  }
  const payer: X402Payer = {
    owner,
    taskId: input.taskId,
    projectId,
    authorize: input.authorize,
  };
  const [listed, readySources, creditCosts] = await Promise.all([
    findListedX402Agent(
      catalogScope,
      agentId,
      sharedTxAsNetworkDb(catalogScope, catalogScope.sharedDb) ??
        catalogScope.networkDb,
    ),
    x402ReadySources(catalogScope),
    requireRates(catalogScope),
  ]);
  if (!listed) throw notFound("x402 agent not found or not listed");
  const listing = buildX402AgentPricingListing(listed.agent.paymentSources, {
    creditCosts,
    readySources,
    network: listed.network,
  });
  if (listing.status === "dropped" || !listing.isPayable) {
    throw unprocessableEntity(
      "The x402 agent is not currently listed as payable on this deployment",
    );
  }
  const resourceSources = sourcesForResource(listed.agent, resource);
  if (resourceSources.length === 0) {
    throw unprocessableEntity(
      "resource does not match a registered x402 resource of this agent",
    );
  }

  // 3. The payer's scope and a balance floor, before any outbound call.
  const sourceNetwork = x402ChainNetwork(resourceSources[0]?.network ?? "");
  let scope = await input.paymentScope(
    sourceNetwork,
    billed,
    catalogScope.sharedDb,
  );
  requireMainnetMasumiPayment(scope);
  if (
    input.coworkerSpendGuard &&
    isRestrictedThirdPartyCoworker(
      input.coworkerSpendGuard.authContext,
      scope.network,
    )
  ) {
    const billingWorkspaceId = await resolveBillingWorkspaceId({
      ownerId: owner.ownerId,
      organizationId: owner.organizationId,
      fallbackWorkspaceId: input.coworkerSpendGuard.workspaceId,
    });
    await assertCoworkerGrantActiveForSpend({
      authContext: input.coworkerSpendGuard.authContext,
      workspaceId: input.coworkerSpendGuard.workspaceId,
      billingWorkspaceId,
      network: scope.network,
    });
  }
  await preflightPayer(payer, scope, MIN_HIRE_CENTS);

  // 4. The unpaid call and its 402.
  const call: X402ResourceCall = {
    url: buildResourceUrl(resource, request.query),
    method: request.method,
    body: request.body,
  };
  const normalization = normalizeWithSourcesOrThrow(
    await fetchPaymentRequired(call),
  );
  const normalized = normalization.paymentRequired;
  if (normalized.x402Version !== SUPPORTED_X402_VERSION) {
    throw unprocessableEntity("Only x402 v2 demands are supported");
  }
  const demandResource = normalized.resource?.url;
  if (
    demandResource !== undefined &&
    normalizeResourceUrl(demandResource) !== resource &&
    normalizeResourceUrl(demandResource) !== call.url
  ) {
    throw unprocessableEntity(
      "The 402 names a different resource than the one requested",
    );
  }

  // 5. The demand against the registered sources of that resource. The node
  // gets only `demand.entry` (narrowOrThrow below) and a repeated key never
  // re-signs, so a same-pair entry for another payTo cannot be signed.
  const demand = verifyX402DemandAgainstAgentSources(
    normalized.accepts,
    resourceSources,
    listed.network,
    { ignoreOtherPayTo: true },
  );
  if (demand.entry.scheme !== SUPPORTED_X402_SCHEME) {
    throw unprocessableEntity("Only the exact x402 scheme is supported");
  }

  // 6. The price and the caller's cap.
  const readySource = findX402ReadySource(
    demand.caip2Network,
    demand.asset,
    readySources,
  );
  if (!readySource) {
    throw unprocessableEntity(
      `The (${demand.caip2Network}, ${demand.asset}) pair is not buy-side ready on this deployment`,
    );
  }
  const cents = calculateCentsFromX402Amount(
    { pair: readySource, amount: demand.amount },
    creditCosts,
  );
  const quotedCredits = convertCentsToCredits(cents);
  if (
    demand.pricingType === PricingType.DYNAMIC &&
    request.maxCredits === undefined
  ) {
    throw badRequest(
      `maxCredits is required for dynamically priced x402 payments. This 402 prices at ${quotedCredits} credits. Nothing was charged.`,
      {
        kind: "x402_max_credits_required",
        extensions: { quotedCredits },
      },
    );
  }
  if (
    request.maxCredits !== undefined &&
    cents > convertCreditsToCents(request.maxCredits)
  ) {
    throw badRequest(
      `This 402 prices at ${quotedCredits} credits, above the maxCredits of ${request.maxCredits} you sent. Nothing was charged.`,
      { extensions: { quotedCredits } },
    );
  }

  // 7. The payer's seat and balance at the price, before signing.
  const demandNetwork = x402ChainNetwork(demand.caip2Network);
  if (demandNetwork !== sourceNetwork) {
    scope = await input.paymentScope(
      demandNetwork,
      billed,
      catalogScope.sharedDb,
    );
    requireMainnetMasumiPayment(scope);
  }
  await preflightPayer(payer, scope, cents);

  // Enforce third-party Coworker Spend Guard BEFORE LLM name generation or
  // signing at the payment node so unapproved, paused, revoked, or over-cap
  // coworkers cannot burn OpenRouter calls, trigger EIP-3009 signing, or
  // consume payment-node signing quota. Always display verified catalog
  // `listed.agent.name` on approvals rather than caller-controlled `request.name`.
  if (input.coworkerSpendGuard) {
    await preflightCoworkerSpendGuard({
      guard: {
        ...input.coworkerSpendGuard,
        agentName: listed.agent.name,
      },
      scope,
      quotedCents: cents,
    });
  }

  const name =
    request.name?.trim() ||
    (
      await openrouterClient.generateJobName(
        { name: listed.agent.name, description: listed.agent.description },
        { resource, method: request.method, body: request.body ?? null },
      )
    )?.trim() ||
    null;

  // 8. Sign. Nothing is charged yet, so every failure here charges nothing.
  const jobId = uuidv7();
  const narrowed = narrowOrThrow(normalized, demand.entry);
  const signResult = await masumiClients("mainnet").payment.payX402(
    {
      evmWalletId: readySource.evmWalletId,
      paymentRequired: narrowed,
      preferredNetwork: demand.caip2Network,
      preferredAsset: demand.asset,
      ...(isX402PaymentIdentifierAdvertised(narrowed)
        ? { paymentIdentifier: `x402job_${jobId}` }
        : {}),
    },
    { signal: AbortSignal.timeout(TASK_X402_SIGN_REQUEST_TIMEOUT_MS) },
  );
  if (signResult.isErr()) {
    const refused = signResult.error.kind === "refused";
    Sentry.captureMessage(
      refused
        ? "x402 job hire refused by the payment node"
        : "x402 job hire sign outcome unknown",
      {
        level: refused ? "error" : "warning",
        tags: {
          error_type: refused ? "x402_job_pay_refused" : "x402_job_pay_unknown",
        },
        // Fixed fields only: the node's message can quote its own response.
        extra: {
          agentId,
          jobId,
          kind: signResult.error.kind,
          status: signResult.error.status ?? null,
        },
      },
    );
    throw refused
      ? badGateway(
          "The payment node refused this payment. Nothing was charged.",
          { kind: "x402_pay_refused" },
        )
      : badGateway(
          "The payment outcome is unknown. Nothing was charged; retry later.",
          { kind: "x402_pay_outcome_unknown" },
        );
  }

  // 9. The signed payment must be the verified demand.
  const verified = await verifySignedX402(
    signResult.value,
    {
      x402Version: normalized.x402Version,
      caip2Network: demand.caip2Network,
      asset: demand.asset,
      amount: demand.amount,
      payTo: demand.payTo,
      scheme: demand.entry.scheme,
      maxTimeoutSeconds: demand.entry.maxTimeoutSeconds,
      domainName: demand.domainName,
      domainVersion: demand.domainVersion,
      assetTransferMethod: demand.entry.extra?.assetTransferMethod ?? null,
      sourceRequirement: sourceRequirementForEntry(
        normalized,
        normalization.requirementSources,
        demand.entry,
      ),
      evmWalletAddress: readySource.evmWalletAddress,
    },
    "x402_job",
  );
  if (!verified.ok) {
    Sentry.captureMessage(`x402 job hire: ${verified.message}`, {
      level: "error",
      tags: { error_type: verified.errorType },
      extra: { agentId, jobId, ...verified.extra },
    });
    throw badGateway(
      "The payment node returned an unusable payment. Nothing was charged; retry later.",
      { kind: "x402_pay_outcome_unknown" },
    );
  }

  // 10. The debit and the Job, together. A lost race keeps the winner's Job.
  const jobInput: X402NewJob = {
    agentId,
    agentBlockchainIdentifier: null,
    agentApiBaseUrl: null,
    ownerId: owner.ownerId,
    creator: input.creator,
    organizationId: owner.organizationId,
    workspaceId: owner.workspaceId,
    inputData: {
      request: {
        resource,
        method: request.method,
        query: request.query ?? null,
        body: request.body ?? null,
      },
      x402: {
        payTo: demand.payTo,
        amount: demand.amount,
        asset: demand.asset,
        network: demand.caip2Network,
      },
    },
    inputSchema: null,
    name,
    projectId,
    taskId: input.taskId,
    ...(input.coworkerSpendGuard
      ? {
          coworkerSpendGuard: {
            ...input.coworkerSpendGuard,
            agentName: listed.agent.name,
          },
        }
      : {}),
  };
  const start = {
    kind: "x402" as const,
    cost: { cents },
    jobId,
    idempotencyKey,
  };
  let created: boolean;
  try {
    created = await serializableTransaction(async (tx) => {
      const [raced] = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM ${scope.networkTable("Job")}
        WHERE "x402IdempotencyKey" = ${idempotencyKey}
      `;
      if (raced) return false;
      await lockAndCheckPayer(tx, payer, scope, cents);
      if (networkUsesSharedSchema()) {
        await createX402Job(scope, jobInput, start, tx);
      } else {
        await writeJobOnNetwork(scope, tx, jobInput, start, undefined);
      }
      return true;
    }, "x402 hire conflicted with a concurrent request. Please retry.");
  } catch (error) {
    // A concurrent hire with this key inserted first.
    const winner = await readX402Job(scope, idempotencyKey);
    if (!winner) throw error;
    return repeatResult(existingJobOrConflict(winner, agentId), scope.network);
  }
  if (!created) {
    const winner = await readX402Job(scope, idempotencyKey);
    if (!winner) throw internalServerError("The x402 Job was not read back");
    return repeatResult(existingJobOrConflict(winner, agentId), scope.network);
  }
  if (cents > 0n && chargesCredits(scope.network)) {
    waitUntil(notifyLowBalanceAfterCharge(billed, scope));
  }

  // 11. The paid call. The charge stands whatever the answer.
  const replay = await replayWithPayment(call, verified.replayHeader, [
    verified.authorization.signature,
    verified.authorization.nonce,
  ]);
  const terminal = await recordReplay(scope, jobId, agentId, replay);

  const job = await readX402Job(scope, idempotencyKey);
  if (!job) throw internalServerError("The x402 Job was not read back");
  const latest = job.events.at(0);
  if (terminal && latest?.status === AgentJobStatus.INITIATED) {
    // The terminal write did not land: answer with what readers will see
    // once the Job is stale.
    job.events.unshift({ ...latest, ...terminal });
  }
  return {
    created: true,
    job,
    network: scope.network,
    quotedCredits,
    chargedCredits: chargesCredits(scope.network) ? quotedCredits : 0,
    httpStatus: replay.httpStatus,
    contentType: replay.contentType,
    result: terminal?.result ?? null,
  };
}
