import { AgentEntryType, type Prisma } from "@sokosumi/database";

import { getEnv } from "@/config/env";
import { buildX402AgentPricingListing } from "@/helpers/x402-agent-listing";
import type { NetworkScope } from "@/lib/db/network-scope";
import { isEvalWorkspace } from "@/lib/evals/eval-guard";
import { readListingInputs } from "./availability";
import { getX402AgentCatalogWhere, hasValidX402DiscoveryUrl } from "./x402";
import { listX402Resources, type X402Resource } from "./x402-resources";

/**
 * X402 agents Soko Bot can pay: the Mainnet x402 catalog gates (listed,
 * online, curated), plus a registry-validated spec copy, so the bot can be
 * told which resources exist before it pays one. Bots pay on Mainnet only.
 */
function botX402Where(): Prisma.AgentWhereInput {
  return {
    ...getX402AgentCatalogWhere("Mainnet"),
    type: AgentEntryType.X402,
    registrySpec: { specValidatedAt: { not: null } },
  };
}

const PAYMENT_SOURCES = {
  // The same rows and order the pay path reads (findListedX402Agent), so
  // "payable" here means payable there.
  where: { scheme: { not: null } },
  include: { amounts: { orderBy: [{ unit: "asc" }, { id: "asc" }] } },
  orderBy: { sourceIndex: "asc" },
} satisfies Prisma.Agent$paymentSourcesArgs;

async function payableFilter(scope: NetworkScope) {
  const { creditCosts, readySources, network } = await readListingInputs(
    scope,
    false,
    true,
  );
  return (
    agent: Parameters<typeof hasValidX402DiscoveryUrl>[0] & {
      paymentSources: Parameters<typeof buildX402AgentPricingListing>[0];
    },
  ) => {
    if (!hasValidX402DiscoveryUrl(agent)) return false;
    const listing = buildX402AgentPricingListing(agent.paymentSources, {
      creditCosts,
      readySources,
      network,
    });
    return listing.status === "listed" && listing.isPayable;
  };
}

/**
 * Whether this workspace's Soko Bot may find and pay x402 resources at all.
 * `*` in the allowlist turns x402 on for every workspace except the eval
 * lanes, whose turns must never pay a real seller.
 */
export async function x402EnabledFor(workspaceId: string): Promise<boolean> {
  const allowed = getEnv().SOKO_BOT_X402_WORKSPACE_IDS;
  if (allowed.includes(workspaceId)) return true;
  return allowed.includes("*") && !(await isEvalWorkspace(workspaceId));
}

/** Payable X402 agents for `find_agents`, most used first. */
export async function searchX402ForBot(scope: NetworkScope, take: number) {
  if (scope.network !== "mainnet") return [];
  const [rows, isPayable] = await Promise.all([
    scope.networkDb.agent.findMany({
      where: botX402Where(),
      orderBy: [{ jobCount: "desc" }, { id: "desc" }],
      take,
      select: {
        id: true,
        name: true,
        summary: true,
        description: true,
        capabilityName: true,
        paymentType: true,
        riskClassification: true,
        type: true,
        x402ResourcesUrl: true,
        openApiSpecUrl: true,
        paymentSources: PAYMENT_SOURCES,
      },
    }),
    payableFilter(scope),
  ]);
  return rows.filter(isPayable).map(({ paymentSources: _, ...row }) => row);
}

export interface BotX402Agent {
  id: string;
  name: string;
  resources: X402Resource[];
}

/**
 * One payable X402 agent with the resources its synced spec lists, or null
 * when it is not listed, not payable, or has no validated spec.
 */
export async function x402AgentForBot(
  scope: NetworkScope,
  agentId: string,
): Promise<BotX402Agent | null> {
  if (scope.network !== "mainnet") return null;
  const [agent, isPayable] = await Promise.all([
    scope.networkDb.agent.findFirst({
      where: { id: agentId, ...botX402Where() },
      select: {
        id: true,
        name: true,
        type: true,
        x402ResourcesUrl: true,
        openApiSpecUrl: true,
        paymentSources: PAYMENT_SOURCES,
        registrySpec: { select: { spec: true, specFormat: true } },
      },
    }),
    payableFilter(scope),
  ]);
  if (!agent?.registrySpec || !isPayable(agent)) return null;
  return {
    id: agent.id,
    name: agent.name,
    resources: listX402Resources({
      spec: agent.registrySpec.spec,
      specFormat: agent.registrySpec.specFormat,
      x402ResourcesUrl: agent.x402ResourcesUrl,
    }),
  };
}

/** Whether `agentId` is an X402 agent at all (for a clear wrong-tool error). */
export async function isX402Agent(scope: NetworkScope, agentId: string) {
  const agent = await scope.networkDb.agent.findFirst({
    where: { id: agentId, isShown: true, type: AgentEntryType.X402 },
    select: { id: true },
  });
  return agent !== null;
}

/**
 * Whole words a resource that looks a person up names in its URL or
 * description ("Personal finance" or "Leadership" must not match).
 */
const PERSON_LOOKUP_WORDS = [
  /\bperson\b/,
  /\bpeople\b/,
  /\bprofiles?\b/,
  /\benrich(ment)?\b/,
  /\blinkedin\b/,
];

export interface BotX402PersonLookup extends X402Resource {
  agentId: string;
  agentName: string;
}

/**
 * Payable resources that look a person up, best match first, so person
 * research can hand the bot one it can pay right away. The ranking is a word
 * match on seller text: a hint for the bot, never a trust decision.
 */
export async function x402PersonLookups(
  scope: NetworkScope,
  take: number,
): Promise<BotX402PersonLookup[]> {
  if (scope.network !== "mainnet") return [];
  const [rows, isPayable] = await Promise.all([
    scope.networkDb.agent.findMany({
      where: botX402Where(),
      orderBy: [{ jobCount: "desc" }, { id: "desc" }],
      take: 50,
      select: {
        id: true,
        name: true,
        type: true,
        x402ResourcesUrl: true,
        openApiSpecUrl: true,
        paymentSources: PAYMENT_SOURCES,
        registrySpec: { select: { spec: true, specFormat: true } },
      },
    }),
    payableFilter(scope),
  ]);
  const score = (item: X402Resource) => {
    const text = `${item.resource} ${item.description ?? ""}`.toLowerCase();
    return PERSON_LOOKUP_WORDS.filter((word) => word.test(text)).length;
  };
  return rows
    .filter((agent) => agent.registrySpec && isPayable(agent))
    .flatMap((agent) =>
      listX402Resources({
        spec: agent.registrySpec?.spec,
        specFormat: agent.registrySpec?.specFormat ?? null,
        x402ResourcesUrl: agent.x402ResourcesUrl,
      }).map((item) => ({
        ...item,
        agentId: agent.id,
        agentName: agent.name,
        score: score(item),
      })),
    )
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, take)
    .map(({ score: _, ...item }) => item);
}
