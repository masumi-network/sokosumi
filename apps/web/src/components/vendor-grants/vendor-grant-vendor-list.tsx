"use client";

import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";

import { VendorMark } from "@/components/agents/vendor-mark";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useNotifications } from "@/contexts/notification-provider";
import type { ActionResultDto } from "@/lib/actions/action-result";
import type { ActionError } from "@/lib/actions/errors/action-error";
import {
  approveMyVendorGrant,
  approveOrganizationVendorGrant,
  createMyVendorGrant,
  createOrganizationVendorGrant,
  denyMyVendorGrant,
  denyOrganizationVendorGrant,
  revokeMyVendorGrant,
  revokeOrganizationVendorGrant,
} from "@/lib/actions/workspace-approval-action";
import {
  isWorkspaceApprovalDeniedOrRevoked,
  isWorkspaceApprovalGranted,
  isWorkspaceApprovalPending,
  type VendorGrantEntry,
  workspaceApprovalStatusMessageKey,
} from "@/lib/utils/workspace-approval";

type VendorGrantsMode = "organization" | "personal";

type VendorGrantsNamespace =
  | "App.Organizations.OrganizationDetail.VendorGrants"
  | "App.Account.VendorGrants";

interface VendorGrantVendorListProps {
  entries: VendorGrantEntry[];
  mode: VendorGrantsMode;
  organizationId?: string;
  emptyLabel: string;
  namespace: VendorGrantsNamespace;
}

export function VendorGrantVendorList({
  entries,
  mode,
  organizationId,
  emptyLabel,
  namespace,
}: VendorGrantVendorListProps) {
  if (entries.length === 0) {
    return <p className="text-muted-foreground text-sm">{emptyLabel}</p>;
  }

  return (
    <ul className="divide-border divide-y rounded-lg border">
      {entries.map((entry) => (
        <VendorCard
          key={entry.vendorId}
          entry={entry}
          mode={mode}
          organizationId={organizationId}
          namespace={namespace}
        />
      ))}
    </ul>
  );
}

interface VendorCardProps {
  entry: VendorGrantEntry;
  mode: VendorGrantsMode;
  organizationId?: string;
  namespace: VendorGrantsNamespace;
}

function VendorCard({
  entry,
  mode,
  organizationId,
  namespace,
}: VendorCardProps) {
  const t = useTranslations(namespace);
  const format = useFormatter();
  const grant = entry.grant;
  const status = grant?.status;
  const isGranted = isWorkspaceApprovalGranted(status);

  function statusLabel(): string | null {
    if (!status) {
      return null;
    }
    // A granted partner is described by what it can do, not by the status.
    return isGranted
      ? t("permissionWorkspace")
      : t(workspaceApprovalStatusMessageKey(status));
  }

  // Only facts the grant records: when access began, whether the partner
  // asked for it, and whether Sokosumi added it when the workspace was
  // created. Never inferred from which vendor it is.
  const since = grant ? (grant.resolvedAt ?? grant.createdAt) : null;
  const grantedDetail =
    isGranted && grant && since
      ? t(
          grant.grantedOnWorkspaceCreate
            ? "grantedOnWorkspaceCreate"
            : grant.requestedByUserId
              ? "grantedOnRequest"
              : "grantedSince",
          {
            date: format.dateTime(new Date(since), { dateStyle: "medium" }),
          },
        )
      : null;

  return (
    <li className="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <VendorMark
            vendor={{
              name: entry.vendorName,
              slug: entry.vendorSlug,
              logos: { light: null, dark: null },
            }}
            className="text-sm font-medium"
          />
          {status ? <Badge variant="muted">{statusLabel()}</Badge> : null}
        </div>
        {grantedDetail ? (
          <p className="text-muted-foreground text-sm">{grantedDetail}</p>
        ) : null}
      </div>

      <VendorCardActions
        entry={entry}
        mode={mode}
        organizationId={organizationId}
        namespace={namespace}
      />
    </li>
  );
}

type VendorCardAction = "approve" | "deny" | "revoke" | "grant";

interface VendorCardActionsProps {
  entry: VendorGrantEntry;
  mode: VendorGrantsMode;
  organizationId?: string;
  namespace: VendorGrantsNamespace;
}

function VendorCardActions({
  entry,
  mode,
  organizationId,
  namespace,
}: VendorCardActionsProps) {
  const tActions = useTranslations(`${namespace}.Actions`);
  const tGrantForm = useTranslations(`${namespace}.GrantForm`);
  const router = useRouter();
  const { refetch: refetchNotifications } = useNotifications();
  const [loadingAction, setLoadingAction] = useState<VendorCardAction | null>(
    null,
  );

  function requireOrganizationId(): string | null {
    if (mode !== "organization") {
      return null;
    }
    return organizationId ?? null;
  }

  async function approveGrant(
    grantId: string,
  ): Promise<ActionResultDto<{ grantId: string }, ActionError>> {
    if (mode === "organization") {
      const id = requireOrganizationId();
      if (!id) {
        return Promise.reject(new Error("Missing organization"));
      }
      return approveOrganizationVendorGrant({
        organizationId: id,
        grantId,
      });
    }
    return approveMyVendorGrant({ grantId });
  }

  async function denyGrant(
    grantId: string,
  ): Promise<ActionResultDto<{ grantId: string }, ActionError>> {
    if (mode === "organization") {
      const id = requireOrganizationId();
      if (!id) {
        return Promise.reject(new Error("Missing organization"));
      }
      return denyOrganizationVendorGrant({
        organizationId: id,
        grantId,
      });
    }
    return denyMyVendorGrant({ grantId });
  }

  async function revokeGrant(
    grantId: string,
  ): Promise<ActionResultDto<{ grantId: string }, ActionError>> {
    if (mode === "organization") {
      const id = requireOrganizationId();
      if (!id) {
        return Promise.reject(new Error("Missing organization"));
      }
      return revokeOrganizationVendorGrant({
        organizationId: id,
        grantId,
      });
    }
    return revokeMyVendorGrant({ grantId });
  }

  async function createGrant(): Promise<
    ActionResultDto<{ grantId: string }, ActionError>
  > {
    if (mode === "organization") {
      const id = requireOrganizationId();
      if (!id) {
        return Promise.reject(new Error("Missing organization"));
      }
      return createOrganizationVendorGrant({
        organizationId: id,
        vendorId: entry.vendorId,
      });
    }
    return createMyVendorGrant({ vendorId: entry.vendorId });
  }

  async function runAction(
    action: VendorCardAction,
    step: () => Promise<ActionResultDto<unknown, ActionError>>,
    successKey:
      | "approveSuccess"
      | "denySuccess"
      | "revokeSuccess"
      | "grantSuccess",
    errorKey: "approveError" | "denyError" | "revokeError" | "grantError",
  ) {
    setLoadingAction(action);
    try {
      const result = await step();
      if (!result.ok) {
        toast.error(result.error?.message ?? tActions(errorKey));
        return;
      }
      toast.success(tActions(successKey));
      router.refresh();
      if (action === "approve" || action === "deny") {
        void refetchNotifications().catch(() => {
          // Feed will catch up on next open / realtime subscribe.
        });
      }
    } catch {
      toast.error(tActions(errorKey));
    } finally {
      setLoadingAction(null);
    }
  }

  if (isWorkspaceApprovalPending(entry.grant?.status) && entry.grant) {
    const grantId = entry.grant.id;

    return (
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        <Button
          size="sm"
          className="h-7 px-2.5"
          disabled={loadingAction !== null}
          onClick={() =>
            runAction(
              "approve",
              () => approveGrant(grantId),
              "approveSuccess",
              "approveError",
            )
          }
          loading={loadingAction === "approve"}
        >
          {tActions("approve")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-7 px-2.5"
          disabled={loadingAction !== null}
          onClick={() =>
            runAction(
              "deny",
              () => denyGrant(grantId),
              "denySuccess",
              "denyError",
            )
          }
          loading={loadingAction === "deny"}
        >
          {tActions("deny")}
        </Button>
      </div>
    );
  }

  if (isWorkspaceApprovalGranted(entry.grant?.status) && entry.grant) {
    return (
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        <Button
          size="sm"
          variant="outline"
          className="h-7 px-2.5"
          disabled={loadingAction !== null}
          onClick={() =>
            runAction(
              "revoke",
              () => revokeGrant(entry.grant!.id),
              "revokeSuccess",
              "revokeError",
            )
          }
          loading={loadingAction === "revoke"}
        >
          {tActions("revoke")}
        </Button>
      </div>
    );
  }

  if (!entry.grant || isWorkspaceApprovalDeniedOrRevoked(entry.grant.status)) {
    return (
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        <Button
          size="sm"
          variant="outline"
          className="h-7 px-2.5"
          disabled={loadingAction !== null}
          onClick={() =>
            runAction(
              "grant",
              () => createGrant(),
              "grantSuccess",
              "grantError",
            )
          }
          loading={loadingAction === "grant"}
        >
          {tGrantForm("submit")}
        </Button>
      </div>
    );
  }

  return null;
}
