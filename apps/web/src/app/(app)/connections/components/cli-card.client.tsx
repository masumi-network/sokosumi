"use client";

import { Terminal } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { AgentTile } from "@/components/agents/directory/agent-tile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

/**
 * Terminal counterpart to Sokosumi MCP: points users straight to the CLI
 * setup guide and command reference under Developer → CLI.
 */
export function CliCard() {
  const t = useTranslations("App.Connections.Cli");
  const router = useRouter();

  return (
    <AgentTile
      onOpen={() => router.push("/developer/cli")}
      avatar={
        <div className="border-border bg-muted flex size-10 items-center justify-center rounded-lg border">
          <Terminal aria-hidden="true" className="text-foreground size-5" />
        </div>
      }
      name={t("name")}
      purpose={t("description")}
      status={<Badge variant="muted">{t("badge")}</Badge>}
      meta={<span className="truncate">{t("platforms")}</span>}
      action={
        <Button asChild size="sm">
          <Link href="/developer/cli">{t("openGuide")}</Link>
        </Button>
      }
    />
  );
}
