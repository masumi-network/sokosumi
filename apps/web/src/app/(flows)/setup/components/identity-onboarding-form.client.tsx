"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { FirstAndLastNameFields } from "@/components/auth/first-and-last-name-fields";
import { CreateOrganizationWizard } from "@/components/organizations/create-organization-wizard/create-organization-wizard";
import { Button } from "@/components/ui/button";
import { Form } from "@/components/ui/form";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useLocationReplace } from "@/hooks/effects/use-location-replace";
import { useResumeOrganizationHandoff } from "@/hooks/effects/use-resume-organization-handoff";
import { WorkspaceGateErrorCode } from "@/lib/actions/errors/error-codes/workspace-gate";
import { createPersonalWorkspaceAction } from "@/lib/actions/workspace-gate/action";
import { activateOrganizationWorkspace } from "@/lib/activate-organization-workspace";
import { persistFirstAndLastName } from "@/lib/auth/persist-user-name";
import {
  type FirstAndLastNameFormType,
  firstAndLastNameFormSchema,
} from "@/lib/schemas/account";
import { cn } from "@/lib/utils";
import { setupAssistantPath } from "@/lib/workspace-gate";

type WorkspaceChoice = "personal" | "organization";

interface IdentityOnboardingFormProps {
  initialName: string;
  initialFirstName: string;
  initialLastName: string;
  /** False when sign-up already gave a valid first and last name. */
  askName: boolean;
  workspaceReady: boolean;
  /**
   * The organization to activate on arrival: the workspace is ready but the
   * session has none in scope, so setup's handoff never ran.
   */
  resumeOrganizationId?: string | null;
  /** Where setup ends: a sanitized same-origin path. */
  returnUrl: string;
}

export function IdentityOnboardingForm({
  initialName,
  initialFirstName,
  initialLastName,
  askName,
  workspaceReady,
  resumeOrganizationId = null,
  returnUrl,
}: IdentityOnboardingFormProps) {
  const t = useTranslations("WorkspaceGate.Identity");
  const tGate = useTranslations("WorkspaceGate");
  const tSchema = useTranslations("Library.Auth.Schema");
  const [choice, setChoice] = useState<WorkspaceChoice>("personal");
  const [wizardOpen, setWizardOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // An organization activation that failed twice. Leaving would loop: the
  // app sends a session with no workspace back here. Setup offers a retry.
  const [failedOrganizationId, setFailedOrganizationId] = useState<
    string | null
  >(null);
  const leavingGateRef = useRef(false);
  // Only someone who gets their first workspace here is offered the
  // assistant; a visit to an already-ready gate goes straight on. A resumed
  // handoff is the first workspace, so it is offered too.
  const [leaveUrl] = useState(() =>
    workspaceReady && !resumeOrganizationId
      ? returnUrl
      : setupAssistantPath(returnUrl),
  );

  const form = useForm<FirstAndLastNameFormType>({
    resolver: zodResolver(firstAndLastNameFormSchema(tSchema)),
    defaultValues: {
      firstName: initialFirstName,
      lastName: initialLastName,
    },
  });

  const leaveToApp = useCallback(() => {
    // activateOrganizationWorkspace persists preferred org via a server
    // action, which refreshes the current URL. Soft router.replace +
    // refresh remounts /setup and cancels the leave. replace (not assign)
    // keeps /setup off the history stack so Back does not bounce-loop.
    window.location.replace(leaveUrl);
  }, [leaveUrl]);

  useLocationReplace(
    workspaceReady &&
      !resumeOrganizationId &&
      failedOrganizationId === null &&
      !wizardOpen &&
      !leavingGateRef.current
      ? leaveUrl
      : null,
  );
  // Not while the wizard is open or a leave is under way: readiness can
  // change mid-wizard, and the wizard hands its organization over itself.
  useResumeOrganizationHandoff(
    wizardOpen || submitting || failedOrganizationId !== null
      ? null
      : resumeOrganizationId,
    (organizationId) => {
      void leaveGateAfterWorkspace(organizationId);
    },
  );

  async function leaveGateAfterWorkspace(organizationId: string | null) {
    leavingGateRef.current = true;
    setSubmitting(true);
    try {
      await activateOrganizationWorkspace(organizationId);
    } catch (error) {
      console.error(
        organizationId === null
          ? "Identity onboarding personal activation failed"
          : "Identity onboarding organization activation failed",
        error,
      );

      if (organizationId !== null) {
        try {
          await activateOrganizationWorkspace(organizationId);
        } catch (retryError) {
          console.error(
            "Identity onboarding organization activation retry failed",
            retryError,
          );
          leavingGateRef.current = false;
          setSubmitting(false);
          setWizardOpen(false);
          setFailedOrganizationId(organizationId);
          return;
        }
      }
    }
    leaveToApp();
  }

  async function persistNames(
    values: FirstAndLastNameFormType,
  ): Promise<boolean> {
    if (
      values.firstName === initialFirstName &&
      values.lastName === initialLastName
    ) {
      return true;
    }

    const result = await persistFirstAndLastName(values, initialName);
    if (result.isErr()) {
      toast.error(result.error ?? t("nameUpdateError"));
      return false;
    }
    return true;
  }

  async function handlePersonalSubmit(values: FirstAndLastNameFormType) {
    setSubmitting(true);
    try {
      if (!(await persistNames(values))) {
        return;
      }

      const createResult = await createPersonalWorkspaceAction({});
      if (!createResult.ok) {
        if (
          createResult.error.code ===
          WorkspaceGateErrorCode.PERSONAL_WORKSPACE_ALREADY_EXISTS
        ) {
          // Already ready — leave the gate instead of toasting create failure.
          await leaveGateAfterWorkspace(null);
          return;
        }
        console.error(
          "Identity onboarding personal create failed",
          createResult.error,
        );
        toast.error(t("personalCreateError"));
        return;
      }

      await leaveGateAfterWorkspace(null);
    } catch (error) {
      console.error("Identity onboarding personal create failed", error);
      toast.error(t("personalCreateError"));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleOrganizationContinue(values: FirstAndLastNameFormType) {
    setSubmitting(true);
    try {
      if (!(await persistNames(values))) {
        return;
      }
      setWizardOpen(true);
    } finally {
      setSubmitting(false);
    }
  }

  function handleSetupSubmit(values: FirstAndLastNameFormType) {
    if (choice === "organization") {
      void handleOrganizationContinue(values);
      return;
    }

    void handlePersonalSubmit(values);
  }

  const { isSubmitting } = form.formState;
  const busy = submitting || isSubmitting;

  // The organization exists once its activation fails: offer the retry.
  const showIdentityFields = !workspaceReady && failedOrganizationId === null;

  // One live region for the whole recovery, so a retry's progress and its
  // failure are both announced; it is empty until an activation fails.
  const recoveryStatus =
    failedOrganizationId === null
      ? ""
      : submitting
        ? t("organizationActivating")
        : t("organizationActivateError");

  return (
    <>
      <p
        role="status"
        className="text-muted-foreground text-center text-sm empty:sr-only"
        data-testid="workspace-gate-recovery-status"
      >
        {recoveryStatus}
      </p>
      {showIdentityFields ? (
        <Form {...form}>
          <form
            onSubmit={(event) => {
              if (askName) {
                void form.handleSubmit(handleSetupSubmit)(event);
                return;
              }
              // The page validates this stored pair. A refresh can hide fields
              // while the form still holds an earlier, possibly invalid draft.
              event.preventDefault();
              handleSetupSubmit({
                firstName: initialFirstName,
                lastName: initialLastName,
              });
            }}
            className="space-y-6"
            data-testid="workspace-gate-identity-form"
          >
            <fieldset className="space-y-6" disabled={busy}>
              {askName ? (
                <FirstAndLastNameFields
                  control={form.control}
                  testIdPrefix="workspace-gate-identity"
                />
              ) : null}

              <div className="space-y-3">
                <RadioGroup
                  value={choice}
                  onValueChange={(value) => {
                    if (value === "personal" || value === "organization") {
                      setChoice(value);
                    }
                  }}
                  aria-label={t("choiceLabel")}
                  className={cn(HOLDER_CLASS, "grid gap-2")}
                  data-testid="workspace-gate-identity-choice"
                >
                  <Label
                    htmlFor="workspace-choice-personal"
                    className={cn(
                      "border-border bg-background press flex cursor-pointer items-start gap-3 rounded-lg border p-4 transition-colors duration-150",
                      choice === "personal"
                        ? "border-foreground"
                        : "hover:border-control-border",
                    )}
                  >
                    <RadioGroupItem
                      value="personal"
                      id="workspace-choice-personal"
                      className="mt-0.5"
                    />
                    <span className="space-y-1">
                      <span className="block text-sm font-medium">
                        {t("personalTitle")}
                      </span>
                      <span className="text-muted-foreground block text-sm font-normal">
                        {t("personalDescription")}
                      </span>
                    </span>
                  </Label>
                  <Label
                    htmlFor="workspace-choice-organization"
                    className={cn(
                      "border-border bg-background press flex cursor-pointer items-start gap-3 rounded-lg border p-4 transition-colors duration-150",
                      choice === "organization"
                        ? "border-foreground"
                        : "hover:border-control-border",
                    )}
                  >
                    <RadioGroupItem
                      value="organization"
                      id="workspace-choice-organization"
                      className="mt-0.5"
                    />
                    <span className="space-y-1">
                      <span className="block text-sm font-medium">
                        {t("organizationTitle")}
                      </span>
                      <span className="text-muted-foreground block text-sm font-normal">
                        {t("organizationDescription")}
                      </span>
                    </span>
                  </Label>
                </RadioGroup>
                <p className="text-muted-foreground text-center text-xs">
                  {t("choiceHint")}
                </p>
              </div>
            </fieldset>

            {/* Outside the fieldset: a disabled fieldset would natively
                disable the button and fade its loading bar. */}
            <Button
              type="submit"
              variant="primary"
              loading={busy}
              className="w-full"
              data-testid="workspace-gate-identity-submit"
            >
              {t("continue")}
            </Button>
          </form>
        </Form>
      ) : (
        <GateLeaving
          retry={
            failedOrganizationId === null
              ? null
              : {
                  label: tGate("retry"),
                  loading: submitting,
                  // Stays mounted through the retry, so focus stays on it.
                  onClick: () => {
                    void leaveGateAfterWorkspace(failedOrganizationId);
                  },
                }
          }
        />
      )}
      <CreateOrganizationWizard
        open={wizardOpen}
        onOpenChange={setWizardOpen}
        onOrganizationReady={(organizationId) => {
          void leaveGateAfterWorkspace(organizationId);
        }}
      />
    </>
  );
}

/** Setup on its way out, or the retry after an activation that failed. */
function GateLeaving({
  retry,
}: {
  retry: { label: string; loading: boolean; onClick: () => void } | null;
}) {
  return (
    <div
      className="flex justify-center py-6"
      data-testid="workspace-gate-leaving"
    >
      {retry === null ? (
        <Loader2 className="size-4 animate-spin motion-reduce:animate-pulse" />
      ) : (
        <Button
          type="button"
          variant="primary"
          loading={retry.loading}
          onClick={retry.onClick}
        >
          {retry.label}
        </Button>
      )}
    </div>
  );
}
