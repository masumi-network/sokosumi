"use client";

import type { AdminMatchedChannelDetail } from "@sokosumi/core-client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type FormEvent, useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import {
  AsyncSearchCombobox,
  buildComboboxLabels,
} from "@/components/admin/async-search-combobox";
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
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  addAdminMatchedChannelParticipantAction,
  addAdminMatchedChannelParticipantsFromOrganizationAction,
  archiveAdminMatchedChannelAction,
  deleteAdminMatchedChannelAction,
  removeAdminMatchedChannelParticipantAction,
  restoreAdminMatchedChannelAction,
} from "@/lib/actions/admin-matched-channels/action";
import {
  searchOrganizationsClient,
  searchUsersClient,
} from "@/lib/actions/admin-search/client";
import type { AdminOrganizationOption } from "@/lib/services/admin-organization.service";
import type { AdminUserOption } from "@/lib/services/admin-user.service";
import { favorAdminMemberOrganizations } from "@/lib/utils/favor-admin-member-organizations";

interface MatchedChannelDetailPanelProps {
  channel: AdminMatchedChannelDetail;
  memberOrganizationIds: string[];
}

export function MatchedChannelDetailPanel({
  channel,
  memberOrganizationIds,
}: MatchedChannelDetailPanelProps) {
  const t = useTranslations("App.Admin.MatchedChannels.Detail");
  const tUser = useTranslations("Components.UserCombobox");
  const tOrg = useTranslations("Components.OrganizationCombobox");
  const router = useRouter();

  const [selectedUser, setSelectedUser] = useState<AdminUserOption | null>(
    null,
  );
  const [selectedOrg, setSelectedOrg] =
    useState<AdminOrganizationOption | null>(null);
  const [isAddingUser, setIsAddingUser] = useState(false);
  const [isAddingOrg, setIsAddingOrg] = useState(false);
  const [removingUserIds, setRemovingUserIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const addingUserRef = useRef(false);
  const addingOrgRef = useRef(false);
  const removingUserIdsRef = useRef<Set<string>>(new Set());
  const archivingRef = useRef(false);
  const restoringRef = useRef(false);
  const deletingRef = useRef(false);
  const isArchived = channel.archivedAt != null;

  const userLabels = buildComboboxLabels(tUser);
  const orgLabels = buildComboboxLabels(tOrg);

  const searchOrganizations = useCallback(
    async (query: string) => {
      const results = await searchOrganizationsClient(query);
      return favorAdminMemberOrganizations(
        results,
        new Set(memberOrganizationIds),
      );
    },
    [memberOrganizationIds],
  );

  async function handleAddUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (addingUserRef.current || isAddingUser) {
      return;
    }
    if (!selectedUser) {
      toast.error(t("userRequired"));
      return;
    }

    addingUserRef.current = true;
    setIsAddingUser(true);
    try {
      const result = await addAdminMatchedChannelParticipantAction({
        input: {
          roomId: channel.id,
          userId: selectedUser.id,
        },
      });
      if (!result.ok) {
        toast.error(result.error.message ?? t("addUserError"));
        return;
      }
      toast.success(
        result.value.outcome === "already_member"
          ? t("alreadyMember")
          : t("addUserSuccess"),
      );
      setSelectedUser(null);
      router.refresh();
    } catch {
      toast.error(t("addUserError"));
    } finally {
      addingUserRef.current = false;
      setIsAddingUser(false);
    }
  }

  async function handleAddOrganization(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (addingOrgRef.current || isAddingOrg) {
      return;
    }
    if (!selectedOrg) {
      toast.error(t("organizationRequired"));
      return;
    }

    addingOrgRef.current = true;
    setIsAddingOrg(true);
    try {
      const result =
        await addAdminMatchedChannelParticipantsFromOrganizationAction({
          input: {
            roomId: channel.id,
            organizationId: selectedOrg.id,
          },
        });
      if (!result.ok) {
        toast.error(result.error.message ?? t("addOrganizationError"));
        return;
      }
      toast.success(
        t("addOrganizationSuccess", {
          added: result.value.added,
          alreadyMember: result.value.alreadyMember,
          totalMembers: result.value.totalMembers,
        }),
      );
      setSelectedOrg(null);
      router.refresh();
    } catch {
      toast.error(t("addOrganizationError"));
    } finally {
      addingOrgRef.current = false;
      setIsAddingOrg(false);
    }
  }

  async function handleRemoveUser(userId: string, name: string) {
    if (removingUserIdsRef.current.has(userId)) {
      return;
    }
    removingUserIdsRef.current.add(userId);
    setRemovingUserIds((current) => new Set(current).add(userId));
    try {
      const result = await removeAdminMatchedChannelParticipantAction({
        input: {
          roomId: channel.id,
          userId,
        },
      });
      if (!result.ok) {
        toast.error(result.error.message ?? t("Roster.removeError"));
        return;
      }
      toast.success(t("Roster.removeSuccess", { name }));
      router.refresh();
    } catch {
      toast.error(t("Roster.removeError"));
    } finally {
      removingUserIdsRef.current.delete(userId);
      setRemovingUserIds((current) => {
        const next = new Set(current);
        next.delete(userId);
        return next;
      });
    }
  }

  async function handleArchive() {
    if (archivingRef.current || isArchiving) {
      return;
    }
    archivingRef.current = true;
    setIsArchiving(true);
    try {
      const result = await archiveAdminMatchedChannelAction({
        input: { roomId: channel.id },
      });
      if (!result.ok) {
        toast.error(result.error.message ?? t("Archive.error"));
        return;
      }
      toast.success(t("Archive.success"));
      setArchiveOpen(false);
      router.push("/admin/matched-channels");
      router.refresh();
    } catch {
      toast.error(t("Archive.error"));
    } finally {
      archivingRef.current = false;
      setIsArchiving(false);
    }
  }

  async function handleRestore() {
    if (restoringRef.current || isRestoring) {
      return;
    }
    restoringRef.current = true;
    setIsRestoring(true);
    try {
      const result = await restoreAdminMatchedChannelAction({
        input: { roomId: channel.id },
      });
      if (!result.ok) {
        toast.error(result.error.message ?? t("Restore.error"));
        return;
      }
      toast.success(t("Restore.success"));
      setRestoreOpen(false);
      router.refresh();
    } catch {
      toast.error(t("Restore.error"));
    } finally {
      restoringRef.current = false;
      setIsRestoring(false);
    }
  }

  async function handleDelete() {
    if (deletingRef.current || isDeleting) {
      return;
    }
    deletingRef.current = true;
    setIsDeleting(true);
    try {
      const result = await deleteAdminMatchedChannelAction({
        input: { roomId: channel.id },
      });
      if (!result.ok) {
        toast.error(result.error.message ?? t("Delete.error"));
        return;
      }
      toast.success(t("Delete.success"));
      setDeleteOpen(false);
      router.push("/admin/matched-channels");
      router.refresh();
    } catch {
      toast.error(t("Delete.error"));
    } finally {
      deletingRef.current = false;
      setIsDeleting(false);
    }
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">
            {channel.name}
          </h1>
          <p className="text-muted-foreground text-sm">
            {t("slugLabel", { slug: channel.slug })}
          </p>
          {channel.topic ? (
            <p className="text-muted-foreground text-sm">{channel.topic}</p>
          ) : null}
          {isArchived ? (
            <p className="text-muted-foreground text-sm">
              {t("archivedBadge")}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isArchived ? (
            <>
              <AlertDialog
                open={restoreOpen}
                onOpenChange={(nextOpen) => {
                  if (restoringRef.current || isRestoring) return;
                  setRestoreOpen(nextOpen);
                }}
              >
                <AlertDialogTrigger asChild>
                  <Button type="button" variant="outline">
                    {t("Restore.button")}
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>
                      {t("Restore.confirmTitle", { name: channel.name })}
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      {t("Restore.confirmDescription")}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={isRestoring}>
                      {t("Restore.cancel")}
                    </AlertDialogCancel>
                    <AlertDialogAction
                      loading={isRestoring}
                      onClick={(event) => {
                        event.preventDefault();
                        void handleRestore();
                      }}
                    >
                      {t("Restore.confirm")}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
              <AlertDialog
                open={deleteOpen}
                onOpenChange={(nextOpen) => {
                  if (deletingRef.current || isDeleting) return;
                  setDeleteOpen(nextOpen);
                }}
              >
                <AlertDialogTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    className="text-semantic-destructive hover:text-semantic-destructive"
                  >
                    {t("Delete.button")}
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>
                      {t("Delete.confirmTitle", { name: channel.name })}
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      {t("Delete.confirmDescription")}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={isDeleting}>
                      {t("Delete.cancel")}
                    </AlertDialogCancel>
                    <AlertDialogAction
                      loading={isDeleting}
                      className="bg-semantic-destructive-solid text-semantic-destructive-foreground hover:bg-destructive-hover"
                      onClick={(event) => {
                        event.preventDefault();
                        void handleDelete();
                      }}
                    >
                      {t("Delete.confirm")}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </>
          ) : (
            <AlertDialog
              open={archiveOpen}
              onOpenChange={(nextOpen) => {
                if (archivingRef.current || isArchiving) return;
                setArchiveOpen(nextOpen);
              }}
            >
              <AlertDialogTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  className="text-semantic-destructive hover:text-semantic-destructive"
                >
                  {t("Archive.button")}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    {t("Archive.confirmTitle", { name: channel.name })}
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    {t("Archive.confirmDescription")}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={isArchiving}>
                    {t("Archive.cancel")}
                  </AlertDialogCancel>
                  <AlertDialogAction
                    loading={isArchiving}
                    className="bg-semantic-destructive-solid text-semantic-destructive-foreground hover:bg-destructive-hover"
                    onClick={(event) => {
                      event.preventDefault();
                      void handleArchive();
                    }}
                  >
                    {t("Archive.confirm")}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
          <Button variant="outline" asChild>
            <Link href="/admin/matched-channels">{t("back")}</Link>
          </Button>
        </div>
      </div>

      <section className="space-y-3">
        <div className="space-y-1">
          <h2 className="text-lg font-medium">{t("Roster.title")}</h2>
          <p className="text-muted-foreground text-sm">
            {t("Roster.description")}
          </p>
        </div>
        {channel.participants.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("Roster.empty")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("Roster.name")}</TableHead>
                <TableHead>{t("Roster.email")}</TableHead>
                <TableHead className="w-[1%] text-right">
                  <span className="sr-only">{t("Roster.actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {channel.participants.map((participant) => (
                <TableRow key={participant.userId}>
                  <TableCell>{participant.name}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {participant.email}
                  </TableCell>
                  <TableCell className="text-right">
                    {isArchived ? null : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        loading={removingUserIds.has(participant.userId)}
                        onClick={() =>
                          void handleRemoveUser(
                            participant.userId,
                            participant.name,
                          )
                        }
                      >
                        {t("Roster.remove")}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      {!isArchived ? (
        <>
          <form onSubmit={handleAddUser} className="space-y-4">
            <div className="space-y-1">
              <h2 className="text-lg font-medium">{t("AddUser.title")}</h2>
              <p className="text-muted-foreground text-sm">
                {t("AddUser.description")}
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="participant-user">{t("AddUser.user")}</Label>
              <AsyncSearchCombobox<AdminUserOption>
                id="participant-user"
                value={selectedUser}
                onChange={setSelectedUser}
                search={searchUsersClient}
                getKey={(user) => user.id}
                getTriggerLabel={(user) => user.name}
                renderOption={(user) => (
                  <span className="flex flex-col">
                    <span>{user.name}</span>
                    <span className="text-muted-foreground text-xs">
                      {user.email}
                    </span>
                  </span>
                )}
                labels={userLabels}
                disabled={isAddingUser}
              />
            </div>
            <Button
              type="submit"
              disabled={!selectedUser}
              loading={isAddingUser}
            >
              {t("AddUser.submit")}
            </Button>
          </form>

          <form onSubmit={handleAddOrganization} className="space-y-4">
            <div className="space-y-1">
              <h2 className="text-lg font-medium">
                {t("AddOrganization.title")}
              </h2>
              <p className="text-muted-foreground text-sm">
                {t("AddOrganization.description")}
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="snapshot-org">
                {t("AddOrganization.organization")}
              </Label>
              <AsyncSearchCombobox<AdminOrganizationOption>
                id="snapshot-org"
                value={selectedOrg}
                onChange={setSelectedOrg}
                search={searchOrganizations}
                getKey={(org) => org.id}
                getTriggerLabel={(org) => org.name}
                renderOption={(org) => (
                  <span className="flex flex-col">
                    <span>{org.name}</span>
                    <span className="text-muted-foreground text-xs">
                      {org.slug}
                    </span>
                  </span>
                )}
                labels={orgLabels}
                disabled={isAddingOrg}
              />
              <p className="text-muted-foreground text-xs">
                {t("AddOrganization.helper")}
              </p>
            </div>
            <Button type="submit" disabled={!selectedOrg} loading={isAddingOrg}>
              {t("AddOrganization.submit")}
            </Button>
          </form>
        </>
      ) : null}
    </div>
  );
}
