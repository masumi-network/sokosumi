"use client";

import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { getMcpUrl } from "@/app/components/MCP/mcp-url";
import { McpUrlDisplay } from "@/app/components/MCP/mcp-url-display";
import { AgentTile } from "@/components/agents/directory/agent-tile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

/**
 * The reverse direction: your own agent reaches into Sokosumi through the
 * hosted MCP server. One card opens the URL to copy and the docs; signing in
 * is OAuth in the client, and the apps that did are under Account.
 */
export function McpCard() {
  const t = useTranslations("App.Connections.Mcp");
  const tMcp = useTranslations("App.MCP");
  const [open, setOpen] = useState(false);
  const url = getMcpUrl();
  return (
    <>
      <AgentTile
        onOpen={() => setOpen(true)}
        avatar={
          // biome-ignore lint/performance/noImgElement: the Sokosumi app icon, a static file
          <img
            src="/images/app-icons/apple-icon-180.png"
            alt=""
            className="size-10 rounded-lg"
          />
        }
        name={t("name")}
        purpose={t("description")}
        status={<Badge variant="muted">{t("hosted")}</Badge>}
        meta={<span className="truncate">{t("anyClient")}</span>}
        action={
          <Button size="sm" onClick={() => setOpen(true)}>
            {t("setUp")}
          </Button>
        }
      />
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side="right"
          className="w-full gap-0 overflow-y-auto sm:max-w-md"
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <SheetHeader>
            <SheetTitle>{t("name")}</SheetTitle>
            <SheetDescription>{t("description")}</SheetDescription>
          </SheetHeader>
          <div className="space-y-3 px-4 pb-4 text-sm">
            <p className="text-muted-foreground text-xs font-medium">
              {tMcp("urlLabel")}
            </p>
            {url ? <McpUrlDisplay url={url} /> : null}
            <p className="text-muted-foreground text-xs">
              {tMcp("existingKeyNote")}
            </p>
            <Button asChild variant="link" size="sm" className="px-0">
              <Link
                href="https://www.masumi.network/dev/sokosumi/mcp"
                target="_blank"
                rel="noopener noreferrer"
              >
                {tMcp("docsLink")}
                <ExternalLink className="size-3" />
              </Link>
            </Button>
            <p className="text-muted-foreground text-xs">
              {t("authorizedApps")}{" "}
              <Link href="/account#sign-in-apps" className="underline">
                {t("authorizedAppsLink")}
              </Link>
            </p>
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
