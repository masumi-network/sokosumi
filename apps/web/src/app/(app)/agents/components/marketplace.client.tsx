"use client";

import { useTranslations } from "next-intl";

import { AgentIcon } from "@/components/agents/agent-icon";
import { AgentVendor } from "@/components/agents/agent-vendor";
import {
  AGENT_TILE_GRID_CLASS,
  AgentTile,
} from "@/components/agents/directory/agent-tile";
import { AgentsNote } from "@/components/agents/directory/agents-page";
import {
  usePageListSearch,
  usePageSearchQuery,
} from "@/components/page-list-search";
import type { CatalogBrowseAgent } from "@/lib/agents/catalog-browse-agent";
import {
  getAgentAuthorResolvedImage,
  getAgentResolvedIcon,
  getShortAgentAuthorName,
} from "@/lib/helpers/agent";

import { MarketplaceCardAction } from "./card-actions.client";

function agentHref(agent: CatalogBrowseAgent): string | null {
  return agent.kind === "cardano" ? `/agents/${agent.id}` : agent.externalUrl;
}

/** Every external agent, narrowed by the page's search. */
export function Marketplace({ agents }: { agents: CatalogBrowseAgent[] }) {
  const t = useTranslations("App.Agents.Directory");
  const query = usePageSearchQuery();
  const shown = usePageListSearch(
    agents.filter((agent) => agentHref(agent)),
    (agent) => ({
      primary: [agent.name],
      secondary: [
        agent.summary,
        agent.description,
        agent.author.name,
        agent.author.organization,
        ...agent.categories.map((category) => category.name),
      ],
    }),
  );

  function meta(agent: CatalogBrowseAgent) {
    const vendor = getShortAgentAuthorName(agent);
    return (
      <AgentVendor
        logo={getAgentAuthorResolvedImage(agent)}
        label={vendor ? t("byVendor", { vendor }) : t("aboutSourceExternal")}
        alt={t("vendorLogo", { agent: agent.name })}
        size="sm"
      />
    );
  }

  if (shown.length === 0) {
    return <AgentsNote>{t(query ? "noMatch" : "marketplaceEmpty")}</AgentsNote>;
  }

  return (
    <ul className={AGENT_TILE_GRID_CLASS}>
      {shown.map((agent) => (
        <li key={agent.id}>
          <AgentTile
            href={agentHref(agent) ?? "/agents"}
            external={agent.kind === "x402"}
            avatar={
              <span className="border-border bg-card-background flex size-10 items-center justify-center rounded-lg border">
                <AgentIcon
                  agent={{
                    name: agent.name,
                    icon: getAgentResolvedIcon(agent),
                  }}
                  className="size-5"
                />
              </span>
            }
            name={agent.name}
            purpose={agent.summary ?? agent.description}
            meta={meta(agent)}
            action={
              agent.kind === "cardano" ? (
                <MarketplaceCardAction
                  agentId={agent.id}
                  agentName={agent.name}
                />
              ) : undefined
            }
          />
        </li>
      ))}
    </ul>
  );
}
