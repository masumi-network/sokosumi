"use client";

import type { BadgeCampaign } from "@sokosumi/core-client";
import { useFormatter, useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";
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
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  deleteAdminBadgeCampaignAction,
  endAdminBadgeCampaignAction,
  startAdminBadgeCampaignAction,
} from "@/lib/actions/admin-badge-campaigns/action";
import { cn } from "@/lib/utils";

import {
  type AnnouncedFeatureLabels,
  BadgeCampaignForm,
} from "./badge-campaign-form";

export type BadgeCampaignStatus = "scheduled" | "live" | "ended";

export interface BadgeCampaignRow {
  campaign: BadgeCampaign;
  /** Resolved on the server, so the table renders the same on both sides. */
  status: BadgeCampaignStatus;
}

export function BadgeCampaignsTable({
  rows,
  featureLabels,
}: {
  rows: BadgeCampaignRow[];
  featureLabels: AnnouncedFeatureLabels;
}) {
  const t = useTranslations("App.Admin.BadgeCampaigns");
  const formatter = useFormatter();
  const [editing, setEditing] = useState<BadgeCampaign | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<BadgeCampaign | null>(null);
  const [pendingAction, setPendingAction] = useState<{
    id: string;
    kind: "start" | "end" | "delete";
  } | null>(null);
  const [isPending, startTransition] = useTransition();
  const busyRef = useRef(false);

  // The reader's own time zone, the one the rest of the app uses.
  function formatDate(date: Date) {
    return formatter.dateTime(date, "dateTimeMedium");
  }

  function handleStartNow(campaign: BadgeCampaign) {
    if (busyRef.current || isPending) {
      return;
    }
    busyRef.current = true;
    setPendingAction({ id: campaign.id, kind: "start" });
    startTransition(async () => {
      try {
        const result = await startAdminBadgeCampaignAction({
          input: { id: campaign.id },
        });
        if (!result.ok) {
          toast.error(t("Toasts.saveFailed"), {
            description: result.error.message,
          });
          return;
        }
        toast.success(t("Toasts.started"));
      } catch {
        toast.error(t("Toasts.saveFailed"));
      } finally {
        busyRef.current = false;
        setPendingAction(null);
      }
    });
  }

  function handleEndNow(campaign: BadgeCampaign) {
    if (busyRef.current || isPending) {
      return;
    }
    busyRef.current = true;
    setPendingAction({ id: campaign.id, kind: "end" });
    startTransition(async () => {
      try {
        const result = await endAdminBadgeCampaignAction({
          input: { id: campaign.id },
        });
        if (!result.ok) {
          toast.error(t("Toasts.saveFailed"), {
            description: result.error.message,
          });
          return;
        }
        toast.success(t("Toasts.ended"));
      } catch {
        toast.error(t("Toasts.saveFailed"));
      } finally {
        busyRef.current = false;
        setPendingAction(null);
      }
    });
  }

  function handleConfirmDelete() {
    if (!deleteTarget || busyRef.current || isPending) {
      return;
    }
    const target = deleteTarget;
    busyRef.current = true;
    setPendingAction({ id: target.id, kind: "delete" });
    startTransition(async () => {
      try {
        const result = await deleteAdminBadgeCampaignAction({
          input: { id: target.id },
        });
        if (!result.ok) {
          toast.error(t("Toasts.deleteFailed"), {
            description: result.error.message,
          });
          return;
        }
        setDeleteTarget(null);
        toast.success(t("Toasts.deleted"));
      } catch {
        toast.error(t("Toasts.deleteFailed"));
      } finally {
        busyRef.current = false;
        setPendingAction(null);
      }
    });
  }

  if (rows.length === 0) {
    return <p className="text-muted-foreground text-sm">{t("Table.empty")}</p>;
  }

  return (
    <>
      <div className={HOLDER_CLASS}>
        <div className={cn(HOLDER_ITEM_CLASS, "overflow-hidden")}>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("Table.feature")}</TableHead>
                <TableHead>{t("Table.startsAt")}</TableHead>
                <TableHead>{t("Table.endsAt")}</TableHead>
                <TableHead>{t("Table.status")}</TableHead>
                <TableHead className="text-right">
                  {t("Table.actions")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(({ campaign, status }) => (
                <TableRow key={campaign.id}>
                  <TableCell className="font-medium">
                    {featureLabels[campaign.feature]}
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {formatDate(campaign.startsAt)}
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {formatDate(campaign.endsAt)}
                  </TableCell>
                  <TableCell>
                    <Badge variant={status === "live" ? "default" : "outline"}>
                      {t(`Status.${status}`)}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={isPending}
                        onClick={() => setEditing(campaign)}
                      >
                        {t("Actions.edit")}
                      </Button>
                      {status === "live" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          loading={
                            pendingAction?.id === campaign.id &&
                            pendingAction.kind === "end"
                          }
                          disabled={
                            isPending &&
                            !(
                              pendingAction?.id === campaign.id &&
                              pendingAction.kind === "end"
                            )
                          }
                          onClick={() => handleEndNow(campaign)}
                        >
                          {t("Actions.endNow")}
                        </Button>
                      ) : null}
                      {status === "scheduled" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          loading={
                            pendingAction?.id === campaign.id &&
                            pendingAction.kind === "start"
                          }
                          disabled={
                            isPending &&
                            !(
                              pendingAction?.id === campaign.id &&
                              pendingAction.kind === "start"
                            )
                          }
                          onClick={() => handleStartNow(campaign)}
                        >
                          {t("Actions.startNow")}
                        </Button>
                      ) : null}
                      {status === "scheduled" ? (
                        <Button
                          size="sm"
                          variant="destructive"
                          loading={
                            pendingAction?.id === campaign.id &&
                            pendingAction.kind === "delete"
                          }
                          disabled={
                            isPending &&
                            !(
                              pendingAction?.id === campaign.id &&
                              pendingAction.kind === "delete"
                            )
                          }
                          onClick={() => setDeleteTarget(campaign)}
                        >
                          {t("Actions.delete")}
                        </Button>
                      ) : null}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>
      <Dialog
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) {
            setEditing(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("Form.editTitle")}</DialogTitle>
            <DialogDescription>
              {editing ? featureLabels[editing.feature] : null}
            </DialogDescription>
          </DialogHeader>
          {editing ? (
            <BadgeCampaignForm
              featureLabels={featureLabels}
              campaign={editing}
              onSaved={() => setEditing(null)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (busyRef.current || isPending) return;
          if (!open) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          {deleteTarget ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>{t("DeleteConfirm.title")}</AlertDialogTitle>
                <AlertDialogDescription>
                  {t("DeleteConfirm.description", {
                    feature: featureLabels[deleteTarget.feature],
                  })}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={isPending}>
                  {t("DeleteConfirm.cancel")}
                </AlertDialogCancel>
                <AlertDialogAction
                  loading={pendingAction?.kind === "delete"}
                  onClick={(event) => {
                    event.preventDefault();
                    handleConfirmDelete();
                  }}
                  className="bg-semantic-destructive-solid text-semantic-destructive-foreground hover:bg-destructive-hover"
                >
                  {t("DeleteConfirm.confirm")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          ) : null}
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
