"use client";

import type { SokoBotVersionDetail } from "@sokosumi/core-client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  archiveAdminSokoBotVersionAction,
  promoteAdminSokoBotVersionAction,
} from "@/lib/actions/admin-soko-bots/action";
import { ADMIN_SOKO_BOT_VERSIONS_ROUTE } from "@/lib/soko-bot/constants";

interface SokoBotVersionActionsProps {
  version: SokoBotVersionDetail;
}

export function SokoBotVersionActions({ version }: SokoBotVersionActionsProps) {
  const t = useTranslations("App.Admin.SokoBots.Versions");
  const router = useRouter();
  const [isPromoting, setIsPromoting] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);
  const [promoteOpen, setPromoteOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const busyRef = useRef(false);
  const isBusy = isPromoting || isArchiving;

  async function handlePromote() {
    if (busyRef.current || isBusy) return;
    busyRef.current = true;
    setIsPromoting(true);
    try {
      const result = await promoteAdminSokoBotVersionAction({
        slug: version.id,
      });
      if (!result.ok) {
        toast.error(result.error.message ?? t("Actions.promoteError"));
        return;
      }
      setPromoteOpen(false);
      toast.success(t("Actions.promoted"));
      router.refresh();
    } catch {
      toast.error(t("Actions.promoteError"));
    } finally {
      busyRef.current = false;
      setIsPromoting(false);
    }
  }

  async function handleArchive() {
    if (busyRef.current || isBusy) return;
    busyRef.current = true;
    setIsArchiving(true);
    try {
      const result = await archiveAdminSokoBotVersionAction({
        slug: version.id,
      });
      if (!result.ok) {
        toast.error(result.error.message ?? t("Actions.archiveError"));
        return;
      }
      setArchiveOpen(false);
      toast.success(t("Actions.archived"));
      router.push(ADMIN_SOKO_BOT_VERSIONS_ROUTE);
      router.refresh();
    } catch {
      toast.error(t("Actions.archiveError"));
    } finally {
      busyRef.current = false;
      setIsArchiving(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Button asChild size="sm" variant="outline">
        <Link
          href={`/admin/soko-bots/lab?version=${encodeURIComponent(version.id)}`}
        >
          {t("Actions.testInLab")}
        </Link>
      </Button>
      <Button asChild size="sm" variant="outline">
        <Link
          href={`${ADMIN_SOKO_BOT_VERSIONS_ROUTE}/new?from=${encodeURIComponent(version.id)}`}
        >
          {t("Actions.duplicate")}
        </Link>
      </Button>
      {version.authored ? (
        <Button asChild size="sm" variant="outline">
          <Link
            href={`${ADMIN_SOKO_BOT_VERSIONS_ROUTE}/${encodeURIComponent(version.id)}?mode=edit`}
          >
            {t("Actions.edit")}
          </Link>
        </Button>
      ) : null}
      {!version.isDefault ? (
        <AlertDialog
          open={promoteOpen}
          onOpenChange={(nextOpen) => {
            if (busyRef.current || isBusy) return;
            setPromoteOpen(nextOpen);
          }}
        >
          <AlertDialogTrigger asChild disabled={isBusy}>
            <Button size="sm" variant="primary" disabled={isBusy}>
              {t("Actions.promote")}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("Actions.promoteTitle")}</AlertDialogTitle>
              <AlertDialogDescription>
                {t("Actions.promoteConfirm")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={isBusy}>
                {t("Actions.cancel")}
              </AlertDialogCancel>
              <AlertDialogAction
                loading={isPromoting}
                onClick={(event) => {
                  event.preventDefault();
                  void handlePromote();
                }}
              >
                {t("Actions.promote")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
      {version.authored ? (
        <div className="flex items-center gap-2">
          <AlertDialog
            open={archiveOpen}
            onOpenChange={(nextOpen) => {
              if (busyRef.current || isBusy) return;
              setArchiveOpen(nextOpen);
            }}
          >
            <AlertDialogTrigger asChild disabled={version.isDefault || isBusy}>
              <Button
                size="sm"
                variant="destructive"
                disabled={version.isDefault || isBusy}
              >
                {t("Actions.archive")}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t("Actions.archiveTitle")}</AlertDialogTitle>
                <AlertDialogDescription>
                  {t("Actions.archiveConfirm")}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={isBusy}>
                  {t("Actions.cancel")}
                </AlertDialogCancel>
                <AlertDialogAction
                  loading={isArchiving}
                  className="bg-semantic-destructive-solid text-semantic-destructive-foreground hover:bg-destructive-hover"
                  onClick={(event) => {
                    event.preventDefault();
                    void handleArchive();
                  }}
                >
                  {t("Actions.archive")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          {version.isDefault ? (
            <span className="text-muted-foreground max-w-48 text-xs">
              {t("Actions.archiveDefaultHint")}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
