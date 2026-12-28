import { getTranslations } from "next-intl/server";

import { CoreAuthReadRetry } from "@/components/auth/core-auth-read-retry";
import { getSession } from "@/lib/auth/auth.server";
import { coreClient } from "@/lib/clients/core.client";

import { JoinCard, JoinInvalidCard } from "./components/join-card";

export const instant = false;

export default async function JoinPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  // Kick off the session read before awaiting params so an anonymous
  // short-circuit and the public link resolution run in parallel.
  const sessionPromise = getSession();
  const { token } = await params;

  let status: "valid" | "expired" | "revoked" | "depleted" | "not_found" =
    "not_found";
  let organization: { name: string; slug: string; logo: string | null } | null =
    null;
  let loadFailed = false;

  try {
    const resolved = await coreClient.resolveOrganizationInviteLink(token);
    status = resolved.data.status;
    organization = resolved.data.organization;
  } catch (error) {
    console.error("Failed to resolve invite link", error);
    loadFailed = true;
  }

  const session = await sessionPromise;

  if (loadFailed) {
    const tError = await getTranslations("App.Error");
    return (
      <div className="w-full max-w-md">
        <CoreAuthReadRetry
          title={tError("unavailableTitle")}
          description={tError("unavailableDescription")}
          retryLabel={tError("tryAgain")}
        />
      </div>
    );
  }

  if (status !== "valid" || !organization) {
    return <JoinInvalidCard status={status} />;
  }

  return (
    <JoinCard token={token} organization={organization} user={session?.user} />
  );
}
