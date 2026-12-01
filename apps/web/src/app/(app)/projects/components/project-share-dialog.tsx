"use client";

import { Copy } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { copyTextWithToast } from "@/hooks/effects/use-clipboard";
import { useFocusWhen } from "@/hooks/effects/use-focus-when";

import { shareProjectAction, stopProjectShareAction } from "../actions";
import { type ShareLink, toShareLink } from "./project-share-link";

interface ProjectShareDialogProps {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Read by the menu item that opened the dialog. */
  link: ShareLink;
  onLinkChange: (link: ShareLink) => void;
}

/**
 * A Project's client progress link: an explicit opt-in that says what the
 * client sees before the link exists, then Copy and Stop sharing.
 */
export function ProjectShareDialog({
  projectId,
  open,
  onOpenChange,
  link,
  onLinkChange,
}: ProjectShareDialogProps) {
  const t = useTranslations("App.Projects.Detail.share");
  const [isPending, startTransition] = useTransition();
  const copyRef = useRef<HTMLButtonElement>(null);
  // Once a link exists, Copy is the next step: focus it, so a second Enter or
  // tap on Create link never lands on Stop sharing.
  useFocusWhen(copyRef, open && Boolean(link), { resetKey: link });

  function run(action: () => Promise<ShareLink>, error: string) {
    startTransition(async () => {
      try {
        onLinkChange(await action());
      } catch {
        toast.error(error);
      }
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !isPending && onOpenChange(next)}
    >
      {/* Phones: anchored to the top, so Close stays put when the link appears. */}
      <DialogContent className="top-4 translate-y-0 sm:top-[50%] sm:translate-y-[-50%]">
        <DialogHeader className="text-left">
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <ul className="text-muted-foreground list-disc space-y-1 pl-6 text-sm">
          <li>{t("sees")}</li>
          <li>{t("neverSees")}</li>
          <li>{t("later")}</li>
        </ul>
        {link ? (
          <div className="space-y-2">
            <Label htmlFor={`project-share-link-${projectId}`}>
              {t("linkLabel")}
            </Label>
            <div className="flex items-center gap-2">
              <Input
                id={`project-share-link-${projectId}`}
                readOnly
                value={link}
                onFocus={(event) => event.currentTarget.select()}
              />
              <Button
                ref={copyRef}
                type="button"
                variant="primary"
                onClick={() =>
                  copyTextWithToast(link, {
                    copySuccessMessage: t("copied"),
                    copyErrorMessage: t("copyError"),
                  })
                }
              >
                <Copy className="size-4" aria-hidden />
                {t("copy")}
              </Button>
            </div>
          </div>
        ) : null}
        <DialogFooter>
          {link ? (
            <Button
              type="button"
              variant="ghost"
              loading={isPending}
              onClick={() =>
                run(async () => {
                  await stopProjectShareAction({ projectId });
                  toast.success(t("stopped"));
                  return null;
                }, t("stopError"))
              }
            >
              {t("stop")}
            </Button>
          ) : (
            <Button
              type="button"
              variant="primary"
              loading={isPending || link === undefined}
              disabled={link === undefined}
              onClick={() =>
                run(
                  async () =>
                    toShareLink(await shareProjectAction({ projectId })),
                  t("createError"),
                )
              }
            >
              {t("create")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
