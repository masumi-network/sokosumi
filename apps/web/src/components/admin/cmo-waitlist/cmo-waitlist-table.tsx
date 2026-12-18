"use client";

import {
  type AdminCmoWaitlistEntry,
  AdminCmoWaitlistStatus,
} from "@sokosumi/core-client";
import {
  ArrowUp,
  CheckCircle2,
  Copy,
  Search,
  Ticket,
  Trash2,
} from "lucide-react";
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
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  deleteAdminCmoWaitlistEntryAction,
  updateAdminCmoWaitlistEntryAction,
} from "@/lib/actions/admin-cmo-waitlist/action";
import { cn } from "@/lib/utils";

type StatusFilter = "all" | AdminCmoWaitlistStatus;
type PendingActionKind = "promote" | "register" | "boost" | "archive";

const DEFAULT_PATRICK_NAME = "Patrick Tobler";
const DEFAULT_PATRICK_ROLE = "Co-founder, CMO.XYZ";
const DEFAULT_PATRICK_AVATAR = "/assets/patrick-tobler.webp";

function resolveVipInviterDefaults(
  entry: AdminCmoWaitlistEntry,
  defaultInviterName: string,
) {
  const invitedBy =
    entry.invitedBy?.trim() ||
    defaultInviterName.trim() ||
    DEFAULT_PATRICK_NAME;
  const isPatrick =
    invitedBy.toLowerCase() === DEFAULT_PATRICK_NAME.toLowerCase();
  return {
    invitedBy,
    inviterRole:
      entry.inviterRole || (isPatrick ? DEFAULT_PATRICK_ROLE : undefined),
    inviterAvatar:
      entry.inviterAvatar || (isPatrick ? DEFAULT_PATRICK_AVATAR : undefined),
  };
}

interface CmoWaitlistTableProps {
  entries: AdminCmoWaitlistEntry[];
  defaultInviterName: string;
}

function badgeVariantForStatus(
  status: AdminCmoWaitlistStatus,
): "default" | "secondary" | "outline" {
  if (status === AdminCmoWaitlistStatus.VIP_INVITED) return "default";
  if (status === AdminCmoWaitlistStatus.REGISTERED) return "secondary";
  return "outline";
}

export function CmoWaitlistTable({
  entries,
  defaultInviterName,
}: CmoWaitlistTableProps) {
  const t = useTranslations("App.Admin.CmoWaitlist");
  const formatter = useFormatter();
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [query, setQuery] = useState("");
  const [pendingAction, setPendingAction] = useState<{
    id: string;
    kind: PendingActionKind;
  } | null>(null);
  const [archiveTarget, setArchiveTarget] =
    useState<AdminCmoWaitlistEntry | null>(null);
  const [isPending, startTransition] = useTransition();
  const busyRef = useRef(false);

  const normalizedQuery = query.trim().toLowerCase();
  const filtered = entries.filter((entry) => {
    if (statusFilter !== "all" && entry.status !== statusFilter) {
      return false;
    }
    if (!normalizedQuery) return true;
    return (
      entry.email.toLowerCase().includes(normalizedQuery) ||
      (entry.name?.toLowerCase().includes(normalizedQuery) ?? false) ||
      (entry.website?.toLowerCase().includes(normalizedQuery) ?? false) ||
      (entry.referralCode?.toLowerCase().includes(normalizedQuery) ?? false) ||
      (entry.referredBy?.toLowerCase().includes(normalizedQuery) ?? false)
    );
  });

  async function handleCopy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast.success(t("Toasts.copied"));
    } catch {
      toast.error(t("Toasts.copyFailed"));
    }
  }

  function handlePromoteVip(entry: AdminCmoWaitlistEntry) {
    if (busyRef.current || isPending) return;
    busyRef.current = true;
    setPendingAction({ id: entry.id, kind: "promote" });
    const inviter = resolveVipInviterDefaults(entry, defaultInviterName);
    startTransition(async () => {
      try {
        const result = await updateAdminCmoWaitlistEntryAction({
          input: {
            id: entry.id,
            status: AdminCmoWaitlistStatus.VIP_INVITED,
            invitedBy: inviter.invitedBy,
            inviterRole: inviter.inviterRole,
            inviterAvatar: inviter.inviterAvatar,
            generateVipToken: !entry.vipToken,
          },
        });
        if (!result.ok) {
          toast.error(t("Toasts.actionFailed"), {
            description: result.error.message,
          });
          return;
        }
        toast.success(t("Toasts.vipCreated"));
      } catch {
        toast.error(t("Toasts.actionFailed"));
      } finally {
        busyRef.current = false;
        setPendingAction(null);
      }
    });
  }

  function handleMarkRegistered(entry: AdminCmoWaitlistEntry) {
    if (busyRef.current || isPending) return;
    busyRef.current = true;
    setPendingAction({ id: entry.id, kind: "register" });
    startTransition(async () => {
      try {
        const result = await updateAdminCmoWaitlistEntryAction({
          input: {
            id: entry.id,
            status: AdminCmoWaitlistStatus.REGISTERED,
          },
        });
        if (!result.ok) {
          toast.error(t("Toasts.actionFailed"), {
            description: result.error.message,
          });
          return;
        }
        toast.success(t("Toasts.updated"));
      } catch {
        toast.error(t("Toasts.actionFailed"));
      } finally {
        busyRef.current = false;
        setPendingAction(null);
      }
    });
  }

  function handleBoost25(entry: AdminCmoWaitlistEntry) {
    if (busyRef.current || isPending) return;
    busyRef.current = true;
    setPendingAction({ id: entry.id, kind: "boost" });
    startTransition(async () => {
      try {
        const result = await updateAdminCmoWaitlistEntryAction({
          input: {
            id: entry.id,
            bonusSpots: entry.bonusSpots + 25,
          },
        });
        if (!result.ok) {
          toast.error(t("Toasts.actionFailed"), {
            description: result.error.message,
          });
          return;
        }
        toast.success(t("Toasts.updated"));
      } catch {
        toast.error(t("Toasts.actionFailed"));
      } finally {
        busyRef.current = false;
        setPendingAction(null);
      }
    });
  }

  function handleConfirmArchive() {
    if (!archiveTarget || busyRef.current || isPending) return;
    const entry = archiveTarget;
    busyRef.current = true;
    setPendingAction({ id: entry.id, kind: "archive" });
    startTransition(async () => {
      try {
        const result = await deleteAdminCmoWaitlistEntryAction({
          input: { id: entry.id },
        });
        if (!result.ok) {
          toast.error(t("Toasts.actionFailed"), {
            description: result.error.message,
          });
          return;
        }
        setArchiveTarget(null);
        toast.success(t("Toasts.archived"));
      } catch {
        toast.error(t("Toasts.actionFailed"));
      } finally {
        busyRef.current = false;
        setPendingAction(null);
      }
    });
  }

  return (
    <section className={HOLDER_CLASS}>
      <div className={cn(HOLDER_ITEM_CLASS, "space-y-4 p-4")}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <ToggleGroup
            type="single"
            value={statusFilter}
            onValueChange={(next) => {
              if (next) setStatusFilter(next as StatusFilter);
            }}
          >
            <ToggleGroupItem value="all">{t("Filters.all")}</ToggleGroupItem>
            <ToggleGroupItem value={AdminCmoWaitlistStatus.WAITLIST}>
              {t("Filters.waitlist")}
            </ToggleGroupItem>
            <ToggleGroupItem value={AdminCmoWaitlistStatus.VIP_INVITED}>
              {t("Filters.vip_invited")}
            </ToggleGroupItem>
            <ToggleGroupItem value={AdminCmoWaitlistStatus.REGISTERED}>
              {t("Filters.registered")}
            </ToggleGroupItem>
          </ToggleGroup>

          <div className="relative w-full max-w-sm">
            <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("Filters.searchPlaceholder")}
              aria-label={t("Filters.searchPlaceholder")}
              className="pl-9"
            />
          </div>
        </div>

        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("Table.rank")}</TableHead>
                <TableHead>{t("Table.person")}</TableHead>
                <TableHead>{t("Table.status")}</TableHead>
                <TableHead>{t("Table.referrals")}</TableHead>
                <TableHead>{t("Table.cuso")}</TableHead>
                <TableHead>{t("Table.links")}</TableHead>
                <TableHead>{t("Table.joined")}</TableHead>
                <TableHead className="text-right">
                  {t("Table.actions")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={8}
                    className="text-muted-foreground py-8 text-center text-sm"
                  >
                    {t("Table.empty")}
                  </TableCell>
                </TableRow>
              ) : (
                filtered.map((entry) => {
                  const isRowPending = (kind: PendingActionKind) =>
                    isPending &&
                    pendingAction?.id === entry.id &&
                    pendingAction.kind === kind;
                  return (
                    <TableRow key={entry.id}>
                      <TableCell className="whitespace-nowrap">
                        {entry.position !== null ? (
                          <div className="space-y-0.5">
                            <span className="font-semibold">
                              #{formatter.number(entry.position)}
                            </span>
                            {entry.totalBoost > 0 ? (
                              <div className="text-muted-foreground text-xs">
                                {t("Table.boostTotal", {
                                  count: entry.totalBoost,
                                })}
                              </div>
                            ) : null}
                          </div>
                        ) : (
                          <span className="text-muted-foreground text-xs">
                            -
                          </span>
                        )}
                      </TableCell>

                      <TableCell>
                        <div className="space-y-0.5">
                          <div className="font-medium">
                            {entry.name ? `${entry.name} · ` : ""}
                            {entry.email}
                          </div>
                          {entry.website ? (
                            <div className="text-muted-foreground text-xs">
                              {entry.website}
                            </div>
                          ) : null}
                          {entry.invitedBy ? (
                            <div className="text-muted-foreground text-xs">
                              {t("Table.invitedByLabel", {
                                name: entry.invitedBy,
                              })}
                            </div>
                          ) : null}
                        </div>
                      </TableCell>

                      <TableCell className="whitespace-nowrap">
                        <Badge variant={badgeVariantForStatus(entry.status)}>
                          {t(`Statuses.${entry.status}`)}
                        </Badge>
                      </TableCell>

                      <TableCell className="whitespace-nowrap">
                        <div className="space-y-0.5 text-sm">
                          <div className="font-medium">
                            {formatter.number(entry.referralCount)}
                          </div>
                          {entry.referredBy ? (
                            <div className="text-muted-foreground text-xs">
                              {t("Table.referredBy", {
                                code: entry.referredBy,
                              })}
                            </div>
                          ) : null}
                        </div>
                      </TableCell>

                      <TableCell className="whitespace-nowrap">
                        <div className="space-y-1 text-xs">
                          <div>
                            {entry.cusoCard ? (
                              <Badge variant="outline">{entry.cusoCard}</Badge>
                            ) : (
                              <span className="text-muted-foreground">
                                {t("Table.noCard")}
                              </span>
                            )}
                          </div>
                          {entry.sharedOnX ? (
                            <div className="font-medium">
                              {t("Table.sharedOnX")}
                            </div>
                          ) : null}
                        </div>
                      </TableCell>

                      <TableCell className="whitespace-nowrap">
                        <div className="flex flex-wrap gap-1.5">
                          {entry.vipInviteUrl ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                entry.vipInviteUrl &&
                                handleCopy(entry.vipInviteUrl)
                              }
                            >
                              <Copy className="mr-1 size-4" />
                              {t("Table.copyVip")}
                            </Button>
                          ) : null}
                          {entry.referralUrl ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() =>
                                entry.referralUrl &&
                                handleCopy(entry.referralUrl)
                              }
                            >
                              <Copy className="mr-1 size-4" />
                              {t("Table.copyRef")}
                            </Button>
                          ) : null}
                        </div>
                      </TableCell>

                      <TableCell className="text-muted-foreground whitespace-nowrap text-xs">
                        {formatter.dateTime(entry.createdAt, "dateTimeMedium")}
                      </TableCell>

                      <TableCell className="whitespace-nowrap text-right">
                        <div className="flex justify-end gap-1.5">
                          {entry.status === AdminCmoWaitlistStatus.WAITLIST ? (
                            <>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                loading={isRowPending("promote")}
                                disabled={isPending && !isRowPending("promote")}
                                onClick={() => handlePromoteVip(entry)}
                              >
                                <Ticket className="mr-1 size-4" />
                                {t("Table.promoteVip")}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                loading={isRowPending("boost")}
                                disabled={isPending && !isRowPending("boost")}
                                onClick={() => handleBoost25(entry)}
                              >
                                <ArrowUp className="mr-1 size-4" />
                                {t("Table.boost25")}
                              </Button>
                            </>
                          ) : null}
                          {entry.status !==
                          AdminCmoWaitlistStatus.REGISTERED ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              loading={isRowPending("register")}
                              disabled={isPending && !isRowPending("register")}
                              onClick={() => handleMarkRegistered(entry)}
                            >
                              <CheckCircle2 className="mr-1 size-4" />
                              {t("Table.markRegistered")}
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            size="icon"
                            className="size-10 md:size-8"
                            variant="ghost"
                            loading={isRowPending("archive")}
                            disabled={isPending && !isRowPending("archive")}
                            onClick={() => setArchiveTarget(entry)}
                            aria-label={t("Table.archive")}
                          >
                            <Trash2 className="size-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
      </div>
      <AlertDialog
        open={archiveTarget !== null}
        onOpenChange={(open) => {
          if (busyRef.current || isPending) return;
          if (!open) setArchiveTarget(null);
        }}
      >
        <AlertDialogContent>
          {archiveTarget ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>{t("ArchiveConfirm.title")}</AlertDialogTitle>
                <AlertDialogDescription>
                  {t("ArchiveConfirm.description", {
                    email: archiveTarget.email,
                  })}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={isPending}>
                  {t("ArchiveConfirm.cancel")}
                </AlertDialogCancel>
                <AlertDialogAction
                  loading={isPending && pendingAction?.kind === "archive"}
                  onClick={(event) => {
                    event.preventDefault();
                    handleConfirmArchive();
                  }}
                  className="bg-semantic-destructive-solid text-semantic-destructive-foreground hover:bg-destructive-hover"
                >
                  {t("ArchiveConfirm.confirm")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          ) : null}
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
