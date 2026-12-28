"use client";

import { type AdminPreprodAccess, MemberRole } from "@sokosumi/core-client";
import { Ellipsis } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  AsyncSearchCombobox,
  buildComboboxLabels,
} from "@/components/admin/async-search-combobox";
import { PreprodAccessSection } from "@/components/admin/preprod-access-section";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ActionResultDto } from "@/lib/actions/action-result";
import { listAdminOrganizationMembersAction } from "@/lib/actions/admin-organizations/action";
import {
  addAdminOrganizationMemberAction,
  assignAdminOrganizationMemberSeatAction,
  removeAdminOrganizationMemberAction,
  unassignAdminOrganizationMemberSeatAction,
  updateAdminOrganizationMemberRoleAction,
} from "@/lib/actions/admin-organizations/member-actions";
import { searchUsersClient } from "@/lib/actions/admin-search/client";
import type { ActionError } from "@/lib/actions/errors/action-error";
import type {
  AdminOrganizationMemberOverviewItem,
  AdminOrganizationMemberOverviewPage,
  AdminOrganizationOverviewDetail,
} from "@/lib/services/admin-organization.service";
import type { AdminUserOption } from "@/lib/services/admin-user.service";
import { formatCreditsForDisplay } from "@/lib/utils/credits";

interface OrganizationDetailPanelProps {
  detail: AdminOrganizationOverviewDetail;
  initialMembersPage: AdminOrganizationMemberOverviewPage;
  /** Null when Core could not answer the read. */
  preprodAccess: AdminPreprodAccess | null;
}

export function OrganizationDetailPanel({
  detail,
  initialMembersPage,
  preprodAccess,
}: OrganizationDetailPanelProps) {
  const t = useTranslations("App.Admin.Organizations.OrganizationDetail");
  const formatter = useFormatter();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [pendingAction, setPendingAction] = useState<
    "add" | "loadMore" | "member" | "remove" | null
  >(null);
  const actionBusyRef = useRef(false);
  const [memberToRemove, setMemberToRemove] =
    useState<AdminOrganizationMemberOverviewItem | null>(null);
  const [members, setMembers] = useState<AdminOrganizationMemberOverviewItem[]>(
    initialMembersPage.members,
  );
  const [memberTotal, setMemberTotal] = useState(initialMembersPage.total);
  const [nextCursor, setNextCursor] = useState(initialMembersPage.nextCursor);
  const latestMembersRequestId = useRef(0);
  const [selectedUser, setSelectedUser] = useState<AdminUserOption | null>(
    null,
  );
  const [selectedRole, setSelectedRole] = useState<
    "owner" | "admin" | "member"
  >("member");

  const showSeatManagement = detail.seatSummary.paidPlan != null;

  function fetchMembersPage(cursor?: string) {
    const requestId = ++latestMembersRequestId.current;
    if (cursor) {
      setPendingAction("loadMore");
    }
    startTransition(async () => {
      try {
        const result = await listAdminOrganizationMembersAction({
          slug: detail.organization.slug,
          cursor,
        });
        if (requestId !== latestMembersRequestId.current) {
          return;
        }
        if (!result.ok) {
          toast.error(result.error.message ?? t("members.loadError"));
          return;
        }
        setMembers((current) =>
          cursor ? [...current, ...result.value.members] : result.value.members,
        );
        setMemberTotal(result.value.total);
        setNextCursor(result.value.nextCursor);
      } catch {
        if (requestId !== latestMembersRequestId.current) {
          return;
        }
        toast.error(t("members.loadError"));
      } finally {
        if (cursor && requestId === latestMembersRequestId.current) {
          setPendingAction((current) =>
            current === "loadMore" ? null : current,
          );
        }
      }
    });
  }

  function refresh() {
    router.refresh();
    fetchMembersPage();
  }

  function handleLoadMore() {
    if (!nextCursor || isPending || actionBusyRef.current) {
      return;
    }
    fetchMembersPage(nextCursor);
  }

  function runMemberAction(
    action: () => Promise<ActionResultDto<void, ActionError>>,
    successMessage: string,
    kind: "add" | "member" | "remove" = "member",
    onSuccess?: () => void,
  ) {
    if (actionBusyRef.current || isPending) {
      return;
    }
    actionBusyRef.current = true;
    setPendingAction(kind);
    startTransition(async () => {
      try {
        const result = await action();
        if (!result.ok) {
          toast.error(result.error.message ?? t("memberActionError"));
          return;
        }
        toast.success(successMessage);
        onSuccess?.();
        refresh();
      } catch {
        toast.error(t("memberActionError"));
      } finally {
        actionBusyRef.current = false;
        setPendingAction(null);
      }
    });
  }

  function handleAddMember() {
    if (!selectedUser) {
      toast.error(t("addMember.userRequired"));
      return;
    }

    const userId = selectedUser.id;
    runMemberAction(
      () =>
        addAdminOrganizationMemberAction({
          slug: detail.organization.slug,
          userId,
          role: selectedRole,
        }),
      t("addMember.success"),
      "add",
      () => setSelectedUser(null),
    );
  }

  function handleConfirmRemove() {
    if (!memberToRemove) {
      return;
    }
    const memberId = memberToRemove.id;
    runMemberAction(
      () =>
        removeAdminOrganizationMemberAction({
          slug: detail.organization.slug,
          memberId,
        }),
      t("removeSuccess"),
      "remove",
      () => setMemberToRemove(null),
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {detail.organization.name}
          </h1>
          <p className="text-muted-foreground text-sm">
            {detail.organization.slug}
          </p>
        </div>
        <Button variant="outline" size="sm" asChild>
          <Link href="/admin/organizations">{t("backToList")}</Link>
        </Button>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <section className="bg-card-background space-y-2 rounded-lg p-4">
          <h2 className="font-medium">{t("billing.title")}</h2>
          <p className="text-sm">
            {t("billing.plan", { plan: detail.billingPlan.plan })}
          </p>
          <p className="text-muted-foreground text-sm">
            {t("billing.mode", { mode: detail.billingPlan.mode })}
          </p>
          <p className="text-muted-foreground text-sm">
            {t("billing.seats", {
              purchased: detail.billingPlan.purchasedSeats,
              assigned: detail.seatSummary.assignedCount,
              unused: detail.seatSummary.unusedSeats,
            })}
          </p>
          {detail.subscription ? (
            <p className="text-sm">
              {t("billing.subscription", {
                plan: detail.subscription.plan,
                status: detail.subscription.status,
              })}
            </p>
          ) : null}
          {detail.enterpriseContract ? (
            <p className="text-sm">
              {t("billing.enterprisePool", {
                credits: formatter.number(
                  formatCreditsForDisplay(
                    detail.enterpriseContract.poolRemainingCredits,
                  ),
                ),
              })}
            </p>
          ) : null}
        </section>

        <section className="bg-card-background space-y-2 rounded-lg p-4">
          <h2 className="font-medium">{t("credits.title")}</h2>
          <p className="text-2xl font-semibold tabular-nums">
            {formatter.number(formatCreditsForDisplay(detail.totalCredits))}
          </p>
          <p className="text-muted-foreground text-sm">
            {t("credits.description")}
          </p>
        </section>
      </div>

      <PreprodAccessSection
        target={{ type: "organization", slug: detail.organization.slug }}
        targetName={detail.organization.name}
        access={preprodAccess}
      />

      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-medium">{t("members.title")}</h2>
            <p className="text-muted-foreground text-sm tabular-nums">
              {t("members.totalCount", { count: memberTotal })}
            </p>
          </div>
          <div className="flex min-w-0 flex-wrap items-end gap-2">
            <div className="min-w-0 w-72">
              <AsyncSearchCombobox<AdminUserOption>
                value={selectedUser}
                onChange={setSelectedUser}
                search={searchUsersClient}
                getKey={(user) => user.id}
                getTriggerLabel={(user) => `${user.name} (${user.email})`}
                renderOption={(user) => (
                  <span className="flex flex-col">
                    <span>{user.name}</span>
                    <span className="text-muted-foreground text-xs">
                      {user.email}
                    </span>
                  </span>
                )}
                labels={buildComboboxLabels(
                  (key) => t(`addMember.combobox.${key}`),
                  { clear: t("addMember.combobox.clear") },
                )}
                allowClear
                disabled={isPending}
              />
            </div>
            <Select
              value={selectedRole}
              onValueChange={(value) =>
                setSelectedRole(value as "owner" | "admin" | "member")
              }
              disabled={isPending}
            >
              <SelectTrigger className="w-32" aria-label={t("members.role")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={MemberRole.OWNER}>
                  {t("roles.owner")}
                </SelectItem>
                <SelectItem value={MemberRole.ADMIN}>
                  {t("roles.admin")}
                </SelectItem>
                <SelectItem value={MemberRole.MEMBER}>
                  {t("roles.member")}
                </SelectItem>
              </SelectContent>
            </Select>
            <Button
              onClick={handleAddMember}
              loading={pendingAction === "add"}
              disabled={!selectedUser || (isPending && pendingAction !== "add")}
            >
              {t("addMember.submit")}
            </Button>
          </div>
        </div>

        {members.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("members.empty")}</p>
        ) : (
          <div
            className="overflow-hidden rounded-lg border"
            aria-busy={isPending}
          >
            <Table>
              <TableHeader className="bg-card-background">
                <TableRow>
                  <TableHead className="pl-4">{t("members.user")}</TableHead>
                  <TableHead>{t("members.role")}</TableHead>
                  <TableHead>{t("members.subscription")}</TableHead>
                  {showSeatManagement ? (
                    <TableHead>{t("members.seat")}</TableHead>
                  ) : null}
                  <TableHead className="pr-4 text-right">
                    {t("members.actions")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {members.map((member) => (
                  <TableRow key={member.id}>
                    <TableCell className="pl-4">
                      <span className="flex flex-col">
                        <span className="font-medium">{member.user.name}</span>
                        <span className="text-muted-foreground text-xs">
                          {member.user.email}
                        </span>
                      </span>
                    </TableCell>
                    <TableCell>
                      <Badge variant="secondary">{member.role}</Badge>
                    </TableCell>
                    <TableCell>
                      {member.subscriptionPlan ? (
                        <span className="flex items-center gap-2">
                          <span>{member.subscriptionPlan}</span>
                          {member.subscriptionStatus ? (
                            <Badge variant="outline">
                              {member.subscriptionStatus}
                            </Badge>
                          ) : null}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    {showSeatManagement ? (
                      <TableCell>
                        {member.seatAssignedAt
                          ? t("members.seatAssigned")
                          : t("members.seatUnassigned")}
                      </TableCell>
                    ) : null}
                    <TableCell className="pr-4 text-right">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={t("members.actions")}
                            disabled={isPending}
                          >
                            <Ellipsis className="size-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            disabled={isPending}
                            onClick={() =>
                              runMemberAction(
                                () =>
                                  updateAdminOrganizationMemberRoleAction({
                                    slug: detail.organization.slug,
                                    memberId: member.id,
                                    role: MemberRole.OWNER,
                                  }),
                                t("roleUpdateSuccess"),
                              )
                            }
                          >
                            {t("actions.makeOwner")}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={isPending}
                            onClick={() =>
                              runMemberAction(
                                () =>
                                  updateAdminOrganizationMemberRoleAction({
                                    slug: detail.organization.slug,
                                    memberId: member.id,
                                    role: MemberRole.ADMIN,
                                  }),
                                t("roleUpdateSuccess"),
                              )
                            }
                          >
                            {t("actions.makeAdmin")}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={isPending}
                            onClick={() =>
                              runMemberAction(
                                () =>
                                  updateAdminOrganizationMemberRoleAction({
                                    slug: detail.organization.slug,
                                    memberId: member.id,
                                    role: MemberRole.MEMBER,
                                  }),
                                t("roleUpdateSuccess"),
                              )
                            }
                          >
                            {t("actions.makeMember")}
                          </DropdownMenuItem>
                          {showSeatManagement ? (
                            member.seatAssignedAt ? (
                              <DropdownMenuItem
                                disabled={isPending}
                                onClick={() =>
                                  runMemberAction(
                                    () =>
                                      unassignAdminOrganizationMemberSeatAction(
                                        {
                                          slug: detail.organization.slug,
                                          memberId: member.id,
                                        },
                                      ),
                                    t("seatUnassignSuccess"),
                                  )
                                }
                              >
                                {t("actions.unassignSeat")}
                              </DropdownMenuItem>
                            ) : (
                              <DropdownMenuItem
                                disabled={isPending}
                                onClick={() =>
                                  runMemberAction(
                                    () =>
                                      assignAdminOrganizationMemberSeatAction({
                                        slug: detail.organization.slug,
                                        memberId: member.id,
                                      }),
                                    t("seatAssignSuccess"),
                                  )
                                }
                              >
                                {t("actions.assignSeat")}
                              </DropdownMenuItem>
                            )
                          ) : null}
                          <DropdownMenuItem
                            variant="destructive"
                            disabled={isPending}
                            onClick={() => setMemberToRemove(member)}
                          >
                            {t("actions.remove")}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}

        {nextCursor ? (
          <div className="flex justify-center">
            <Button
              variant="outline"
              onClick={handleLoadMore}
              loading={pendingAction === "loadMore"}
              disabled={isPending && pendingAction !== "loadMore"}
            >
              {t("members.loadMore")}
            </Button>
          </div>
        ) : null}
      </section>

      <AlertDialog
        open={memberToRemove !== null}
        onOpenChange={(nextOpen) => {
          if (actionBusyRef.current || isPending) return;
          if (!nextOpen) setMemberToRemove(null);
        }}
      >
        <AlertDialogContent>
          {memberToRemove ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>{t("removeConfirm.title")}</AlertDialogTitle>
                <AlertDialogDescription>
                  {t("removeConfirm.description", {
                    name: memberToRemove.user.name,
                    email: memberToRemove.user.email,
                  })}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={isPending}>
                  {t("removeConfirm.cancel")}
                </AlertDialogCancel>
                <AlertDialogAction
                  loading={pendingAction === "remove"}
                  onClick={(event) => {
                    event.preventDefault();
                    handleConfirmRemove();
                  }}
                  className="bg-semantic-destructive-solid text-semantic-destructive-foreground hover:bg-destructive-hover"
                >
                  {t("removeConfirm.confirm")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          ) : null}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
