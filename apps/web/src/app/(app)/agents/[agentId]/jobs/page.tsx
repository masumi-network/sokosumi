import { Suspense } from "react";
import { getCachedMyJobs } from "@/app/agents/[agentId]/jobs/_lib/get-cached-my-jobs";
import { NetworkNotFoundOffer } from "@/components/network/network-not-found-offer.client";
import { getCoreAgentById } from "@/lib/agents/core-loaders";
import { getSession } from "@/lib/auth/auth.server";
import { getNotFoundOfferNetwork } from "@/lib/network/request-network.server";

type Params = { params: Promise<{ agentId: string }> };

async function SinglePaneAgentOffer({ params }: Params) {
  const { agentId } = await params;
  const [agent, { jobs }] = await Promise.all([
    getCoreAgentById(agentId),
    getCachedMyJobs(agentId),
  ]);
  if (agent || jobs.length > 0) return null;
  const offer = await getNotFoundOfferNetwork(await getSession());
  return offer ? <NetworkNotFoundOffer kind="agent" network={offer} /> : null;
}

export default function JobsPage({ params }: Params) {
  return (
    <Suspense fallback={null}>
      <SinglePaneAgentOffer params={params} />
    </Suspense>
  );
}
