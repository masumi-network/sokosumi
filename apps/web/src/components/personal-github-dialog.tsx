"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckCircle2 } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { SiGithub } from "react-icons/si";
import { toast } from "sonner";
import { GithubAccessDialog } from "@/app/personal-assistant/components/github-access-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { personalGithubAction } from "@/lib/actions/seo-connections/action";
import { SOKO_BOT_ROUTE } from "@/lib/soko-bot/constants";
import { startSokoBotConnect } from "@/lib/soko-bot/start-integration-connect";

// A shared bot's console lists its own accounts. Only the viewer's personal
// connection can authorize a file check or a new audit grant.
function usePersonalGithub() {
  const instance = useId();
  return useQuery({
    queryKey: ["personal-github", instance],
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const result = await personalGithubAction({});
      if (!result.ok) throw new Error("github");
      return result.value;
    },
  });
}

export function CusoGithubConnection() {
  const t = useTranslations("App.SokoBot.Integrations");
  const [open, setOpen] = useState(false);
  const settings = usePersonalGithub();
  const connected = settings.data?.connected;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border p-4">
      <SiGithub aria-hidden className="size-5 shrink-0" />
      <div className="min-w-40 flex-1 space-y-1">
        <p className="text-sm font-medium flex items-center gap-1.5">
          {connected && <CheckCircle2 aria-hidden className="size-4" />}
          {connected ? t("githubCusoConnected") : "GitHub"}
        </p>
        <p className="text-sm text-muted-foreground">{t("githubCuso")}</p>
      </div>
      {!connected && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          loading={settings.isPending}
          onClick={() => setOpen(true)}
        >
          {t("githubManagePersonal")}
        </Button>
      )}
      {open && (
        <GithubSetup settings={settings} onClose={() => setOpen(false)} />
      )}
    </div>
  );
}

export function PersonalGithubDialog({ onClose }: { onClose: () => void }) {
  const settings = usePersonalGithub();
  return <GithubSetup settings={settings} onClose={onClose} />;
}

function GithubSetup({
  settings,
  onClose,
}: {
  settings: ReturnType<typeof usePersonalGithub>;
  onClose: () => void;
}) {
  const t = useTranslations("App.SokoBot.Integrations");
  const connect = useMutation({
    mutationFn: async (
      access: "read_only" | "managed_read_only" | "read_write",
    ) => {
      if (access === "read_write") throw new Error("access");
      const back = new URL(window.location.pathname, window.location.origin);
      const params = new URLSearchParams(window.location.search);
      // The callback passes through Composio. Leave out search text and unrelated parameters.
      for (const key of ["view", "auditId", "projectId"]) {
        const value = params.get(key);
        if (value) back.searchParams.set(key, value);
      }
      if (back.searchParams.has("auditId"))
        back.searchParams.set("connected", "github");
      const error = await startSokoBotConnect("github", {
        githubAccess: access,
        returnTo: back.pathname + back.search,
      });
      if (error) throw new Error("connect");
    },
    onError: () => toast.error(t("connectError")),
  });
  const data = settings.data;
  if (data && !data.needsAssistant && !data.connected)
    return (
      <GithubAccessDialog
        personal
        apps={
          data.installUrl
            ? [{ access: "read_only", installUrl: data.installUrl }]
            : []
        }
        managed={data.managed}
        busy={connect.isPending}
        onClose={onClose}
        onConnect={connect.mutate}
      />
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("githubTitle")}</DialogTitle>
          <DialogDescription role="status">
            {settings.isPending
              ? t("githubChecking")
              : settings.isError
                ? t("githubCheckFailed")
                : data?.needsAssistant
                  ? t("githubAssistantRequired")
                  : t("githubAlreadyConnected")}
          </DialogDescription>
        </DialogHeader>
        {data?.needsAssistant && (
          <DialogFooter>
            <Button asChild>
              <Link href={SOKO_BOT_ROUTE}>{t("githubSetupAssistant")}</Link>
            </Button>
          </DialogFooter>
        )}
        {settings.isError && (
          <DialogFooter>
            <Button onClick={() => void settings.refetch()}>
              {t("tryAgain")}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
