"use client";

import type {
  OrganizationDeletionEvaluation,
  OrganizationRecord,
} from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { type Dispatch, type SetStateAction, useState } from "react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

import { OrganizationRemoveBlocked } from "./blocked";
import OrganizationRemoveForm from "./form";

interface OrganizationRemoveModalProps {
  open: boolean;
  onOpenChange: Dispatch<SetStateAction<boolean>>;
  organization: OrganizationRecord;
  blockers?: OrganizationDeletionEvaluation["blockers"];
  preflightFailed?: boolean;
  otherMemberCount?: number;
  isActiveOrganization?: boolean;
}

export default function OrganizationRemoveModal({
  open,
  onOpenChange,
  organization,
  blockers = [],
  preflightFailed = false,
  otherMemberCount = 0,
  isActiveOrganization = false,
}: OrganizationRemoveModalProps) {
  const t = useTranslations("Components.Organizations.RemoveModal");
  const [isLoading, setIsLoading] = useState(false);

  const handleOpenChange = (open: boolean) => {
    if (isLoading) {
      return;
    }
    onOpenChange(open);
  };

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent className="w-md">
        {blockers.length > 0 && !preflightFailed ? (
          <OrganizationRemoveBlocked
            organization={organization}
            blockers={blockers}
            otherMemberCount={otherMemberCount}
            isActiveOrganization={isActiveOrganization}
          />
        ) : (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle className="text-center text-lg font-medium">
                {t("title")}
              </AlertDialogTitle>
              <AlertDialogDescription className="text-muted-foreground text-center text-base">
                {t("description", { organization: organization.name })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <OrganizationRemoveForm
              organization={organization}
              setIsLoading={setIsLoading}
              onOpenChange={onOpenChange}
              preflightFailed={preflightFailed}
            />
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
