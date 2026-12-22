import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { CoreUnavailableNotice } from "@/app/components/core-unavailable-notice.client";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { signInRedirectPath } from "@/lib/auth/auth.server";
import { sanitizeAuthRedirectPath } from "@/lib/auth/auth.utils";
import { readRouteSession } from "@/lib/auth/route-session";
import { userService } from "@/lib/services/user.service";
import { needsWorkspaceChoice, workspaceGatePath } from "@/lib/workspace-gate";

import { loadWorkspaceGateSearchParams } from "../search-params";
import { WorkspaceChoice } from "./workspace-choice.client";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("WorkspaceGate.Choose");
  return { title: t("title") };
}

interface WorkspaceChoicePageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Where the app frame sends a session whose workspace is gone. */
export default async function WorkspaceChoicePage({
  searchParams,
}: WorkspaceChoicePageProps) {
  const sessionRead = await readRouteSession();
  if (sessionRead.status === "unavailable") {
    return <CoreUnavailableNotice />;
  }
  if (sessionRead.status === "signedOut") {
    redirect(await signInRedirectPath());
  }
  const { next } = await loadWorkspaceGateSearchParams(searchParams);
  const returnUrl = sanitizeAuthRedirectPath(next ?? undefined);

  const workspaces = (await userService.getMyWorkspaces())?.workspaces ?? [];
  if (workspaces.length === 0) {
    redirect(workspaceGatePath(returnUrl));
  }
  const activeOrganizationId =
    sessionRead.session.session.activeOrganizationId ?? null;
  if (!needsWorkspaceChoice(workspaces, activeOrganizationId)) {
    redirect(returnUrl);
  }

  const t = await getTranslations("WorkspaceGate.Choose");
  return (
    <Card className="w-full">
      <CardHeader>
        <CardTitle>
          <h1>{t("title")}</h1>
        </CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <WorkspaceChoice
          organizations={workspaces.flatMap(({ organizationId, name }) =>
            organizationId ? [{ id: organizationId, name }] : [],
          )}
          returnUrl={returnUrl}
        />
      </CardContent>
    </Card>
  );
}
