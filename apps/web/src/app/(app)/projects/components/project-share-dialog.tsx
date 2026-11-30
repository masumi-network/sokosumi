"use client";

import type { ProjectShare } from "@sokosumi/core-client";
import { Copy } from "lucide-react";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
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

import { shareProjectAction, stopProjectShareAction } from "../actions";

/** null: no link yet; undefined: still reading it. */
export type ShareState = ProjectShare | null | undefined;

interface ProjectShareDialogProps {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Read by the menu item that opened the dialog. */
  share: ShareState;
  onShareChange: (share: ShareState) => void;
}

/**
 * A Project's client progress link: an explicit opt-in that says what the
 * client sees before the link exists, then Copy and Stop sharing.
 */
export function ProjectShareDialog({
  projectId,
  open,
  onOpenChange,
  share,
  onShareChange,
}: ProjectShareDialogProps) {
  const t = useTranslations("App.Projects.Detail.share");
  const [isPending, startTransition] = useTransition();
  const link = share
    ? new URL(`/share/${share.token}`, window.location.origin).toString()
    : null;

  function run(action: () => Promise<ShareState>, error: string) {
    startTransition(async () => {
      try {
        onShareChange(await action());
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
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <ul className="text-muted-foreground list-disc space-y-1 pl-5 text-sm">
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
                type="button"
                variant="outline"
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
          {share ? (
            <Button
              type="button"
              variant="destructive"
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
              loading={isPending || share === undefined}
              disabled={share === undefined}
              onClick={() =>
                run(() => shareProjectAction({ projectId }), t("createError"))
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
