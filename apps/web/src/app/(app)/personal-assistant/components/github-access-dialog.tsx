"use client";

import type { SokoBotIntegrations } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { GithubRepositorySetup } from "@/components/github-repository-setup";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type GithubApp = NonNullable<SokoBotIntegrations["githubApps"]>[number];

export function GithubAccessDialog({
  personal = false,
  managed = false,
  apps,
  busy,
  onClose,
  onConnect,
}: {
  personal?: boolean;
  managed?: boolean;
  apps: SokoBotIntegrations["githubApps"];
  busy: boolean;
  onClose: () => void;
  onConnect: (access: GithubApp["access"] | "managed_read_only") => void;
}) {
  const t = useTranslations("App.SokoBot.Integrations");
  const [access, setAccess] = useState<
    GithubApp["access"] | "managed_read_only"
  >(
    apps?.some((app) => app.access === "read_only")
      ? "read_only"
      : "managed_read_only",
  );
  const selected =
    access === "managed_read_only"
      ? managed
      : apps?.some((app) => app.access === access);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto overscroll-contain"
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>{t("githubTitle")}</DialogTitle>
          <DialogDescription>
            {personal && t("githubPersonal")}{" "}
            {selected
              ? !personal && t("githubDescription")
              : t("githubUnavailable")}
          </DialogDescription>
        </DialogHeader>
        {selected && (
          <GithubRepositorySetup
            apps={apps}
            managed={managed}
            access={access}
            onChange={setAccess}
            busy={busy}
          />
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onClose}
          >
            {t("githubCancel")}
          </Button>
          {selected && (
            <Button
              type="button"
              loading={busy}
              onClick={() => onConnect(access)}
            >
              {t("githubAuthorize")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
