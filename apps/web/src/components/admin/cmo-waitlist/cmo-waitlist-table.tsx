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
import { useState, useTransition } from "react";
import { toast } from "sonner";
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
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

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
    setPendingId(entry.id);
    startTransition(async () => {
      const result = await updateAdminCmoWaitlistEntryAction({
        input: {
          id: entry.id,
          status: AdminCmoWaitlistStatus.VIP_INVITED,
          invitedBy: entry.invitedBy || defaultInviterName || "Patrick Tobler",
          inviterRole: entry.inviterRole || "Co-founder, CMO.XYZ",
          inviterAvatar: entry.inviterAvatar || "/assets/patrick-tobler.webp",
          generateVipToken: !entry.vipToken,
        },
      });
      setPendingId(null);
      if (!result.ok) {
        toast.error(t("Toasts.actionFailed"), {
          description: result.error.message,
        });
        return;
      }
      toast.success(t("Toasts.vipCreated"));
    });
  }

  function handleMarkRegistered(entry: AdminCmoWaitlistEntry) {
    setPendingId(entry.id);
    startTransition(async () => {
      const result = await updateAdminCmoWaitlistEntryAction({
        input: {
          id: entry.id,
          status: AdminCmoWaitlistStatus.REGISTERED,
        },
      });
      setPendingId(null);
      if (!result.ok) {
        toast.error(t("Toasts.actionFailed"), {
          description: result.error.message,
        });
        return;
      }
      toast.success(t("Toasts.updated"));
    });
  }

  function handleBoost25(entry: AdminCmoWaitlistEntry) {
    setPendingId(entry.id);
    startTransition(async () => {
      const result = await updateAdminCmoWaitlistEntryAction({
        input: {
          id: entry.id,
          bonusSpots: entry.bonusSpots + 25,
        },
      });
      setPendingId(null);
      if (!result.ok) {
        toast.error(t("Toasts.actionFailed"), {
          description: result.error.message,
        });
        return;
      }
      toast.success(t("Toasts.updated"));
    });
  }

  function handleArchive(entry: AdminCmoWaitlistEntry) {
    setPendingId(entry.id);
    startTransition(async () => {
      const result = await deleteAdminCmoWaitlistEntryAction({
        input: { id: entry.id },
      });
      setPendingId(null);
      if (!result.ok) {
        toast.error(t("Toasts.actionFailed"), {
          description: result.error.message,
        });
        return;
      }
      toast.success(t("Toasts.archived"));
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
                  const rowBusy = isPending && pendingId === entry.id;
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
                                loading={rowBusy}
                                disabled={isPending}
                                onClick={() => handlePromoteVip(entry)}
                              >
                                <Ticket className="mr-1 size-4" />
                                {t("Table.promoteVip")}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={isPending}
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
                              disabled={isPending}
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
                            disabled={isPending}
                            onClick={() => handleArchive(entry)}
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
    </section>
  );
}
