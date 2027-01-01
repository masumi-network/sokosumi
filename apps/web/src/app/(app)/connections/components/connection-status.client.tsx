"use client";

import type { Connection } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";

export function ConnectionStatus({ connection }: { connection: Connection }) {
  const t = useTranslations("App.Connections.List.status");
  const github = useTranslations("App.SokoBot.Integrations");
  if (connection.githubAccess === "unavailable")
    return <Badge variant="destructive">{github("githubCheckFailed")}</Badge>;
  if (connection.status !== "connected")
    return <Badge variant="destructive">{t("needs_reconnect")}</Badge>;
  if (connection.githubAccess === "managed_read_only")
    return <Badge variant="muted">{github("githubManaged")}</Badge>;
  return (
    <Badge variant="muted">
      {connection.githubAccess === "read_only"
        ? github("githubReadOnly")
        : connection.githubAccess === "read_write"
          ? github("githubReadWrite")
          : t("connected")}
    </Badge>
  );
}
