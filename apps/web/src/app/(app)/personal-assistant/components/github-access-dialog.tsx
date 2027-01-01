"use client";

import type { SokoBotIntegrations } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";

type GithubApp = NonNullable<SokoBotIntegrations["githubApps"]>[number];

export function GithubAccessDialog({
  personal = false,
  apps,
  busy,
  onClose,
  onConnect,
}: {
  personal?: boolean;
  apps: SokoBotIntegrations["githubApps"];
  busy: boolean;
  onClose: () => void;
  onConnect: (access: GithubApp["access"]) => void;
}) {
  const t = useTranslations("App.SokoBot.Integrations");
  const [access, setAccess] = useState<GithubApp["access"]>("read_only");
  const selected = apps?.find((app) => app.access === access);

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
          <>
            <RadioGroup
              value={access}
              onValueChange={(value) =>
                setAccess(value === "read_write" ? "read_write" : "read_only")
              }
              disabled={busy}
              aria-label={t("githubTitle")}
              className="gap-0"
            >
              {apps?.map((app) => (
                <label
                  key={app.access}
                  className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium"
                >
                  <RadioGroupItem value={app.access} />
                  {app.access === "read_only"
                    ? t("githubReadOnly")
                    : t("githubReadWrite")}
                </label>
              ))}
            </RadioGroup>
            <div className="space-y-2 text-sm">
              <a
                href={selected.installUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium underline underline-offset-4"
              >
                {t("githubRepositories")}
              </a>
              <p className="text-muted-foreground">{t("githubInstall")}</p>
            </div>
          </>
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
              onClick={() => onConnect(selected.access)}
            >
              {t("githubAuthorize")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
