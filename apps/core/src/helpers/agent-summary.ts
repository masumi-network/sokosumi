import { type Agent, type CreditCost, PricingType } from "@sokosumi/database";
import { convertCentsToCredits } from "@sokosumi/utils";
import {
  getAgentDescription,
  getAgentIcon,
  getAgentImage,
  getAgentName,
} from "@/helpers/agent";
import { getAgentCost } from "@/helpers/agent-cost";
import type { AgentListRelations } from "@/lib/agent-catalog/list";
import { recordCoreWarning } from "@/lib/evlog";
import {
  getAgentLegalFromAgent,
  getAuthorFromAgent,
} from "@/schemas/agent.schema";
import { mapCategoryForApi } from "@/schemas/category.schema";

/**
 * Agent row shape required to build a catalog-style agent summary: pricing,
 * denormalized jobCount, ordered categories, optional metadata overrides and
 * rating metrics.
 */
export type AgentSummaryRow = Agent &
  Omit<AgentListRelations, "paymentSources">;

/**
 * Maps already-fetched agent rows to the catalog summary shape returned by
 * `GET /v1/agents`: resolves overrides, computes per-agent credits from the
 * credit cost table, and attaches execution + rating metrics.
 *
 * List path skips average-execution SQL (`averageTime` is null); detail still
 * computes it. Execution count uses denormalized `Agent.jobCount`.
 */
export function buildAgentSummaries(
  agents: AgentSummaryRow[],
  creditCosts: CreditCost[],
) {
  const agentsWithCredits = agents
    .map((agent) => {
      // A registry replay rewrites pricing per agent (delete + recreate of the
      // amount rows), so a concurrent read can momentarily see FIXED pricing
      // with no amounts. That is one transient row, not a broken page: drop it
      // from this listing instead of failing the whole request.
      if (
        agent.pricing.pricingType === PricingType.FIXED &&
        (!agent.pricing.fixedPricing ||
          agent.pricing.fixedPricing.amounts.length === 0)
      ) {
        recordCoreWarning(
          { operation: "agent_summaries", agentId: agent.id },
          {
            message:
              "An agent was left out of a listing while its pricing is rewritten",
            why: "The agent has fixed pricing without amounts, as a registry replay leaves it for a moment",
            fix: "Nothing, unless the same agent keeps being skipped: then check its pricing rows.",
          },
        );
        return null;
      }

      const cost = getAgentCost(agent, creditCosts);
      return {
        ...agent,
        credits: convertCentsToCredits(cost.cents),
      };
    })
    .filter((agent) => agent !== null)
    .map((agent) => ({
      ...agent,
      name: getAgentName(agent),
      description: getAgentDescription(agent),
      image: getAgentImage(agent),
      icon: getAgentIcon(agent),
      author: getAuthorFromAgent(agent),
      legal: getAgentLegalFromAgent(agent),
      categories: (agent.categories ?? []).map(mapCategoryForApi),
    }));

  return agentsWithCredits.map((agent) => ({
    ...agent,
    metrics: {
      executions: {
        count: agent.jobCount,
        averageTime: null,
      },
      ratings: agent.ratings,
    },
  }));
}
