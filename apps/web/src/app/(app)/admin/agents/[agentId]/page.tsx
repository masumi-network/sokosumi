import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { AgentMetadataForm } from "@/components/admin/agents/agent-metadata-form";
import { AgentImage } from "@/components/admin/agents/agent-registry-badges";
import { AgentRegistrySummary } from "@/components/admin/agents/agent-registry-summary";
import { AgentVisibilityToggle } from "@/components/admin/agents/agent-visibility-toggle";
import { Button } from "@/components/ui/button";
import { adminAgentService } from "@/lib/services/admin-agent.service";

export const instant = false;

export const metadata: Metadata = {
  title: "Agent overrides",
  description: "Edit marketplace metadata overrides for an agent",
};

interface AdminAgentDetailPageProps {
  params: Promise<{ agentId: string }>;
}

export default async function AdminAgentDetailPage({
  params,
}: AdminAgentDetailPageProps) {
  const { agentId } = await params;
  const [detail, t] = await Promise.all([
    adminAgentService.getAgent(agentId),
    getTranslations("App.Admin.Agents.AgentDetail"),
  ]);

  if (!detail) {
    notFound();
  }

  return (
    <div className="min-h-full w-full">
      <div className="space-y-8 px-4 py-2">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex w-full min-w-0 items-start gap-4 sm:w-auto sm:flex-1">
            <AgentImage
              src={detail.resolved.image}
              alt=""
              className="size-14"
            />
            <div className="min-w-0 space-y-3">
              <div className="space-y-1">
                <h1 className="text-2xl font-semibold tracking-tight break-words">
                  {detail.resolved.name}
                </h1>
                <p className="text-muted-foreground text-sm">{t("subtitle")}</p>
              </div>
              <AgentVisibilityToggle
                agentId={agentId}
                initialIsShown={detail.registry.isShown}
                status={detail.registry.status}
                type={detail.registry.type}
              />
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="order-first sm:order-none"
            asChild
          >
            <Link href="/admin/agents">{t("backToList")}</Link>
          </Button>
        </div>

        <AgentRegistrySummary registry={detail.registry} />

        <AgentMetadataForm agentId={agentId} detail={detail} />
      </div>
    </div>
  );
}
