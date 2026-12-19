import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { CoreUnavailableNotice } from "@/app/components/core-unavailable-notice.client";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { signInRedirectPath } from "@/lib/auth/auth.server";
import { sanitizeAuthRedirectPath } from "@/lib/auth/auth.utils";
import { readRouteSession } from "@/lib/auth/route-session";
import { coreClient } from "@/lib/clients/core.client";
import { getPendingOrganizationJoinToken } from "@/lib/pending-organization-join-cookie";
import { firstAndLastNameFormSchema } from "@/lib/schemas/account";
import { organizationService } from "@/lib/services/organization.service";
import { userService } from "@/lib/services/user.service";
import { isWorkspaceReady, organizationToActivate } from "@/lib/workspace-gate";
import {
  isJoinLinkDuplicateOfInvitation,
  pendingInvitesDescriptionKey,
  resolveWorkspaceGateSurface,
  type WorkspaceGateQueueItem,
  type WorkspaceGateSurface,
} from "@/lib/workspace-gate-queue";

import { IdentityOnboardingForm } from "./components/identity-onboarding-form.client";
import { PendingInvitesQueue } from "./components/pending-invites-queue.client";
import { WorkspaceGateRetry } from "./components/workspace-gate-retry.client";
import { WorkspaceGateSignOut } from "./components/workspace-gate-sign-out.client";
import { loadWorkspaceGateSearchParams } from "./search-params";

// Blocks on purpose: the gate reads the session and `next` before it can
// render anything, and it has no app shell worth prefetching.
export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("WorkspaceGate");
  return { title: t("title") };
}

interface WorkspaceGatePageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function WorkspaceGatePage({
  searchParams,
}: WorkspaceGatePageProps) {
  // Same shape as the app shell. `getSessionOrRedirect` throws on a Core
  // outage; reading the session here shows the shell's outage notice instead
  // of the generic card in `(flows)/error.tsx`.
  const sessionRead = await readRouteSession();
  if (sessionRead.status === "unavailable") {
    return <CoreUnavailableNotice />;
  }
  if (sessionRead.status === "signedOut") {
    redirect(await signInRedirectPath());
  }
  const session = sessionRead.session;

  let gate: string | null = null;
  let workspaceAccessLoadFailed = false;

  try {
    const workspaceAccess = await userService.getWorkspaceAccess();
    if (!workspaceAccess) {
      // Session exists but Core's workspaces list is missing — treat as
      // temporary failure, not identity onboarding (user must understand why
      // they cannot enter).
      workspaceAccessLoadFailed = true;
    } else {
      gate = workspaceAccess.gate;
    }
  } catch (error) {
    console.error("Failed to load workspace access for gate page", error);
    workspaceAccessLoadFailed = true;
  }

  // Org create flips the gate to ready while the wizard is still open.
  // Stay on this page and keep the identity form mounted so client state
  // survives the server-action refresh. The form leaves when the wizard
  // is not open.
  const workspaceReady = !workspaceAccessLoadFailed && isWorkspaceReady(gate);
  const resumeOrganizationId = workspaceReady
    ? await readResumeOrganizationId(
        session.session.activeOrganizationId ?? null,
      )
    : null;

  const queue =
    workspaceAccessLoadFailed || workspaceReady
      ? { items: [] as WorkspaceGateQueueItem[], invitationsLoadFailed: false }
      : await loadWorkspaceGateQueueItems();
  const queueItems = queue.items;
  const invitationCount = queueItems.filter(
    (item) => item.kind === "invitation",
  ).length;
  const hasJoinLink = queueItems.some((item) => item.kind === "join");

  const surface: WorkspaceGateSurface = workspaceReady
    ? "identity-onboarding"
    : resolveWorkspaceGateSurface({
        workspaceAccessLoadFailed,
        gate,
        invitationCount,
        invitationsLoadFailed: queue.invitationsLoadFailed,
        hasJoinLink,
      });

  const t = await getTranslations("WorkspaceGate");
  // Same-origin paths only: an absolute or protocol-relative `next` ends at `/`.
  const { next } = await loadWorkspaceGateSearchParams(searchParams);
  const returnUrl = sanitizeAuthRedirectPath(next ?? undefined);

  const titleKey =
    surface === "unavailable"
      ? "unavailableTitle"
      : surface === "pending-invites"
        ? "pendingInvitesTitle"
        : "identityTitle";
  const initialFirstName = session.user.firstName?.trim() ?? "";
  const initialLastName = session.user.lastName?.trim() ?? "";
  // Sign-up asks for both parts. Ask again only for an account without a
  // valid pair, so a hidden field can never fail validation on submit.
  const askName = !firstAndLastNameFormSchema().safeParse({
    firstName: initialFirstName,
    lastName: initialLastName,
  }).success;
  const descriptionKey =
    surface === "unavailable"
      ? "unavailableDescription"
      : surface === "pending-invites"
        ? pendingInvitesDescriptionKey({ invitationCount, hasJoinLink })
        : askName
          ? "identityDescriptionEnter"
          : "identityDescriptionChoose";
  const showIdentityForm = surface === "identity-onboarding";
  const showPendingQueue = surface === "pending-invites";

  // The first step a new account sees: the same open layout as the Soko Bot
  // setup that follows it, not a card. It stays this branch once the
  // workspace exists, so the form keeps its state through that refresh and
  // still sends a new account on to the assistant.
  if (showIdentityForm) {
    return (
      <div
        className="mx-auto flex w-full max-w-md flex-col gap-8 py-12"
        data-workspace-gate-page
        data-gate={surface}
      >
        {workspaceReady ? null : (
          <header className="flex flex-col gap-2 text-center">
            <h1 className="text-foreground text-3xl font-light tracking-tight text-balance">
              {t(titleKey)}
            </h1>
            <p className="text-muted-foreground text-sm text-pretty">
              {t(descriptionKey)}
            </p>
          </header>
        )}
        <IdentityOnboardingForm
          key="identity-onboarding"
          initialName={session.user.name?.trim() ?? ""}
          initialFirstName={initialFirstName}
          initialLastName={initialLastName}
          askName={askName}
          workspaceReady={workspaceReady}
          resumeOrganizationId={resumeOrganizationId}
          returnUrl={returnUrl}
        />
      </div>
    );
  }

  return (
    <Card className="w-full" data-workspace-gate-page data-gate={surface}>
      <CardHeader>
        <CardTitle>
          <h1>{t(titleKey)}</h1>
        </CardTitle>
        <CardDescription>{t(descriptionKey)}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {showPendingQueue ? (
          <PendingInvitesQueue
            items={queueItems}
            initialName={session.user.name?.trim() ?? ""}
            initialFirstName={session.user.firstName}
            initialLastName={session.user.lastName}
            returnUrl={returnUrl}
          />
        ) : (
          <p className="text-muted-foreground text-sm">
            {t("unavailableBody")}
          </p>
        )}
      </CardContent>
      {surface === "unavailable" ? (
        <CardFooter
          className="flex flex-wrap justify-end gap-2"
          data-workspace-gate-actions
        >
          <WorkspaceGateRetry />
          <WorkspaceGateSignOut userId={session.user.id} />
        </CardFooter>
      ) : null}
    </Card>
  );
}

async function loadWorkspaceGateQueueItems(): Promise<{
  items: WorkspaceGateQueueItem[];
  invitationsLoadFailed: boolean;
}> {
  const items: WorkspaceGateQueueItem[] = [];
  let invitationsLoadFailed = false;

  try {
    const invitations =
      await organizationService.getMyPendingOrganizationInvitations();
    for (const invitation of invitations) {
      items.push({
        kind: "invitation",
        id: invitation.id,
        organizationId: invitation.organizationId,
        organizationName: invitation.organization.name,
        organizationSlug: invitation.organization.slug,
      });
    }
  } catch (error) {
    console.error("Failed to load pending organization invitations", error);
    invitationsLoadFailed = true;
  }

  const joinToken = await getPendingOrganizationJoinToken();
  if (!joinToken) {
    return { items, invitationsLoadFailed };
  }

  try {
    const resolved = await coreClient.resolveOrganizationInviteLink(joinToken);
    if (resolved.data.status === "valid" && resolved.data.organization) {
      const joinSlug = resolved.data.organization.slug;
      if (
        !isJoinLinkDuplicateOfInvitation(
          items
            .filter((item) => item.kind === "invitation")
            .map((item) => item.organizationSlug),
          joinSlug,
        )
      ) {
        items.push({
          kind: "join",
          token: joinToken,
          organizationName: resolved.data.organization.name,
          organizationSlug: joinSlug,
        });
      }
    }
  } catch (error) {
    console.error("Failed to resolve pending organization join token", error);
  }

  return { items, invitationsLoadFailed };
}

/**
 * The organization to open for a session with no workspace in scope, so the
 * gate can finish the handoff a reload interrupted. Same request's cached
 * Workspaces read; a failure leaves the gate as it was.
 */
async function readResumeOrganizationId(
  activeOrganizationId: string | null,
): Promise<string | null> {
  try {
    const workspaces = await userService.getMyWorkspaces();
    return workspaces
      ? organizationToActivate(workspaces.workspaces, activeOrganizationId)
      : null;
  } catch (error) {
    console.error("Failed to read workspaces to resume setup", error);
    return null;
  }
}
