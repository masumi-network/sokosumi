import type {
  ConnectSokoBotIntegrationRequest,
  SokoBotIntegrations,
} from "@sokosumi/core-client";
import { useFormatter, useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { disconnectSokoBotIntegrationAction } from "@/lib/actions/soko-bot/action";
import { startSokoBotConnect } from "@/lib/soko-bot/start-integration-connect";
import { useSokoBotTargetId } from "./soko-bot-target";

export type SokoBotIntegration = SokoBotIntegrations["integrations"][number];

/** Connect sends the owner through Composio's OAuth and back to the return page. */
export function useIntegrationActions() {
  const t = useTranslations("App.SokoBot.Integrations");
  const [busy, setBusy] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const botId = useSokoBotTargetId();

  const [githubOpen, setGithubOpen] = useState(false);

  function connect(
    provider: string,
    githubAccess?: ConnectSokoBotIntegrationRequest["githubAccess"],
  ) {
    if (provider === "github" && !githubAccess) {
      setGithubOpen(true);
      return;
    }
    setBusy(provider);
    startTransition(async () => {
      const error = await startSokoBotConnect(provider, {
        botId,
        githubAccess,
      });
      if (error) {
        setBusy(null);
        toast.error(error.message ?? t("connectError"));
      }
    });
  }

  function disconnect(provider: string) {
    setBusy(provider);
    startTransition(async () => {
      const result = await disconnectSokoBotIntegrationAction({
        provider,
        botId,
      });
      setBusy(null);
      if (!result.ok) {
        toast.error(result.error.message ?? t("disconnectError"));
        return;
      }
      toast.success(t("disconnected"));
    });
  }

  return { busy, connect, disconnect, githubOpen, setGithubOpen };
}

/** Whether the connection needs the owner to sign in again. */
export function needsReconnect(integration: SokoBotIntegration): boolean {
  return (
    integration.githubAccess === "reconnect" ||
    integration.status === "FAILED" ||
    integration.status === "REVOKED" ||
    Boolean(integration.lastErrorAt)
  );
}

export function describeIntegration(
  integration: SokoBotIntegration,
  t: ReturnType<typeof useTranslations<"App.SokoBot.Integrations">>,
  format: ReturnType<typeof useFormatter>,
  // Without `now`, next-intl logs ENVIRONMENT_FALLBACK for every call.
  now: Date,
): string {
  const readsMail = integration.kinds.includes("email");
  const readsCalendar = integration.kinds.includes("calendar");
  switch (integration.status) {
    case "ACTIVE":
      if (integration.lastErrorAt && integration.lastError) {
        return t("lastError", { error: integration.lastError.slice(0, 80) });
      }
      if (integration.provider === "github") {
        switch (integration.githubAccess) {
          case "managed_read_only":
            return t("githubManaged");
          case "read_only":
            return t("githubReadOnly");
          case "read_write":
            return t("githubReadWrite");
          case "unavailable":
            return t("githubCheckFailed");
          default:
            return t("githubReconnect");
        }
      }
      // A calendar is read when a briefing or meeting needs it, not polled.
      if (readsCalendar && !readsMail) {
        return integration.lastIngestAt
          ? t("lastRead", {
              when: format.relativeTime(
                new Date(integration.lastIngestAt),
                now,
              ),
            })
          : t("connectedNotRead");
      }
      return integration.lastIngestAt
        ? t("lastChecked", {
            when: format.relativeTime(new Date(integration.lastIngestAt), now),
          })
        : readsMail
          ? t("connectedNotChecked")
          : t("connectedTools");
    case "PENDING":
      return t("pending");
    case "FAILED":
    case "REVOKED":
      return integration.lastError ?? t("failed");
    default:
      return readsMail
        ? readsCalendar
          ? t("kindsMailCalendar")
          : t("kindsMail")
        : readsCalendar
          ? t("kindsCalendar")
          : t("kindsGeneric");
  }
}
