"use client";

import {
  type CoworkerGrant,
  ThirdPartyCoworkerTaskPolicy,
} from "@sokosumi/core-client";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { updateWorkspaceThirdPartyPolicyAction } from "@/lib/actions/coworker-grants/action";
import { cn } from "@/lib/utils";
import { CoworkerGrantRow } from "./coworker-grant-row";

const TASK_POLICIES: readonly ThirdPartyCoworkerTaskPolicy[] = [
  ThirdPartyCoworkerTaskPolicy.APPROVE_EACH_TASK,
  ThirdPartyCoworkerTaskPolicy.GRANTED_COWORKERS,
  ThirdPartyCoworkerTaskPolicy.BLOCK_THIRD_PARTY,
];

interface WorkspaceCoworkerGrantsClientProps {
  workspaceId: string;
  organizationSlug?: string | null;
  initialPolicy: ThirdPartyCoworkerTaskPolicy;
  grants: CoworkerGrant[];
  canEdit: boolean;
}

export function WorkspaceCoworkerGrantsClient({
  workspaceId,
  organizationSlug,
  initialPolicy,
  grants,
  canEdit,
}: WorkspaceCoworkerGrantsClientProps) {
  const t = useTranslations("Components.CoworkerGrants");
  const router = useRouter();
  const [policy, setPolicy] =
    useState<ThirdPartyCoworkerTaskPolicy>(initialPolicy);
  const [syncedInitialPolicy, setSyncedInitialPolicy] =
    useState<ThirdPartyCoworkerTaskPolicy>(initialPolicy);
  const [isPending, startTransition] = useTransition();
  const isSubmittingRef = useRef(false);

  if (syncedInitialPolicy !== initialPolicy) {
    setSyncedInitialPolicy(initialPolicy);
    if (!isSubmittingRef.current) {
      setPolicy(initialPolicy);
    }
  }

  function handlePolicyChange(nextPolicy: ThirdPartyCoworkerTaskPolicy) {
    if (
      !canEdit ||
      isPending ||
      isSubmittingRef.current ||
      nextPolicy === policy
    ) {
      return;
    }
    const previous = policy;
    isSubmittingRef.current = true;
    setPolicy(nextPolicy);
    startTransition(async () => {
      try {
        const result = await updateWorkspaceThirdPartyPolicyAction({
          workspaceId,
          organizationSlug,
          thirdPartyCoworkerTaskPolicy: nextPolicy,
        });
        if (!result.ok) {
          setPolicy(previous);
          toast.error(t("policySaveError"));
          return;
        }
        toast.success(t("policySaveSuccess"));
        router.refresh();
      } catch {
        setPolicy(previous);
        toast.error(t("policySaveError"));
      } finally {
        isSubmittingRef.current = false;
      }
    });
  }

  return (
    <Card id="coworker-safety-grants">
      <CardHeader className="space-y-1.5">
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <fieldset className="space-y-2" disabled={!canEdit || isPending}>
          <legend className="text-foreground text-sm font-medium">
            {t("taskAddPolicyTitle")}
          </legend>
          <p className="text-muted-foreground text-xs">
            {t("taskAddPolicyDescription")}
          </p>
          <div className="grid grid-cols-1 gap-2 pt-1 md:grid-cols-3">
            {TASK_POLICIES.map((option) => (
              <label
                key={option}
                className={cn(
                  "border-border flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2.5 text-xs transition-colors",
                  policy === option ? "bg-muted" : "bg-background",
                )}
              >
                <input
                  type="radio"
                  name={`third-party-policy-${workspaceId}`}
                  value={option}
                  checked={policy === option}
                  onChange={() => handlePolicyChange(option)}
                  className="mt-0.5"
                />
                <span className="space-y-0.5">
                  <span className="text-foreground block font-medium">
                    {t(`taskAddPolicy.${option}`)}
                  </span>
                  <span className="text-muted-foreground block">
                    {t(`taskAddPolicyHint.${option}`)}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <section className="space-y-3">
          <h3 className="text-foreground text-sm font-medium">
            {t("grantsListTitle")}
          </h3>
          {grants.length === 0 ? (
            <p className="text-muted-foreground border-border rounded-lg border border-dashed px-4 py-6 text-center text-xs">
              {t("grantsEmpty")}
            </p>
          ) : (
            <div className="space-y-2.5">
              {grants.map((grant) => (
                <CoworkerGrantRow
                  key={grant.id}
                  workspaceId={workspaceId}
                  organizationSlug={organizationSlug}
                  grant={grant}
                  canEdit={canEdit}
                />
              ))}
            </div>
          )}
        </section>
      </CardContent>
    </Card>
  );
}
