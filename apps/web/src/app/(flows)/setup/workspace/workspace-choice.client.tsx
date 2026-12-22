"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { activateOrganizationWorkspaceWithRetry } from "@/lib/activate-organization-workspace";

interface WorkspaceChoiceProps {
  organizations: { id: string; name: string }[];
  /** Where the choice ends: a sanitized same-origin path. */
  returnUrl: string;
}

export function WorkspaceChoice({
  organizations,
  returnUrl,
}: WorkspaceChoiceProps) {
  const t = useTranslations("WorkspaceGate");
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);

  async function handleChoose(organizationId: string) {
    setBusyId(organizationId);
    if (await activateOrganizationWorkspaceWithRetry(organizationId)) {
      router.replace(returnUrl);
    } else {
      toast.error(t("Pending.activateError"));
      setBusyId(null);
    }
    // Shows the new workspace, or the list without one that is gone.
    router.refresh();
  }

  return (
    <ul className="space-y-3">
      {organizations.map(({ id, name }) => (
        <li
          key={id}
          className="border-border flex items-center justify-between gap-3 rounded-lg border p-4"
        >
          <p className="min-w-0 truncate text-sm font-medium">{name}</p>
          <Button
            type="button"
            aria-label={t("Choose.openOrganization", { name })}
            disabled={busyId !== null}
            loading={busyId === id}
            onClick={() => void handleChoose(id)}
          >
            {t("Choose.open")}
          </Button>
        </li>
      ))}
    </ul>
  );
}
