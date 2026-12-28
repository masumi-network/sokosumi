"use client";

import type { Project } from "@sokosumi/core-client";
import { isEmptyOrValidWebsiteUrl, normalizeWebsiteUrl } from "@sokosumi/utils";
import { track } from "@vercel/analytics";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { ProjectBrandSetup } from "@/app/projects/components/project-brand-setup";
import { ProjectBriefingField } from "@/app/projects/components/project-briefing-field";
import { PROJECT_NAME_MAX_LENGTH } from "@/app/projects/project-briefing";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createProject } from "@/lib/actions/project/action";
import { cn } from "@/lib/utils";

const SETUP_STEPS = 3;

export type ProjectCreationSource =
  | "projects_page"
  | "task_form"
  | "project_switcher";

interface CreateProjectWizardProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialName?: string;
  suggestedWebsite?: string;
  suggestedName?: string;
  creationSource?: ProjectCreationSource;
  onSuccess?: (projectId: string, name: string, project?: Project) => void;
  onCloseAutoFocus?: (event: Event) => void;
}

export function CreateProjectWizard({
  open,
  onOpenChange,
  initialName = "",
  suggestedWebsite,
  suggestedName,
  creationSource,
  onSuccess,
  onCloseAutoFocus,
}: CreateProjectWizardProps) {
  const t = useTranslations("App.Projects");
  const [step, setStep] = useState(0);
  const [editedName, setName] = useState<string>();
  const name =
    editedName ??
    (initialName || suggestedName?.slice(0, PROJECT_NAME_MAX_LENGTH) || "");
  const [editedWebsite, setWebsite] = useState<string>();
  const website = editedWebsite ?? suggestedWebsite ?? "";
  const [briefing, setBriefing] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [createdProjectId, setCreatedProjectId] = useState<string | null>(null);
  const [createdProject, setCreatedProject] = useState<Project | null>(null);
  const createdProjectRef = useRef<Project | null>(null);
  const trimmedName = name.trim();
  const normalizedWebsite = normalizeWebsiteUrl(website);
  const isWebsiteValid = isEmptyOrValidWebsiteUrl(website);
  const canContinueFromName = trimmedName.length > 0 && isWebsiteValid;
  const isBrandStep = createdProjectId !== null && Boolean(normalizedWebsite);

  function storeCreatedProject(project: Project | null) {
    createdProjectRef.current = project;
    setCreatedProject(project);
  }

  function handleBrandChange(brand: {
    logo?: string | null;
    designMd?: Project["designMd"];
  }) {
    const current = createdProjectRef.current;
    if (!current) {
      return;
    }
    storeCreatedProject({ ...current, ...brand });
  }

  function completeCreatedProject() {
    if (!createdProjectId) {
      return;
    }
    onSuccess?.(
      createdProjectId,
      trimmedName,
      createdProjectRef.current ?? createdProject ?? undefined,
    );
    onOpenChange(false);
  }

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen && isSubmitting) {
      return;
    }
    if (!nextOpen && createdProjectId) {
      onSuccess?.(
        createdProjectId,
        trimmedName,
        createdProjectRef.current ?? createdProject ?? undefined,
      );
    }
    onOpenChange(nextOpen);
  }

  async function handleCreate() {
    if (!canContinueFromName || isSubmitting) {
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await createProject({
        name: trimmedName,
        briefing: briefing.trim() || null,
        websiteUrl: normalizedWebsite,
      });
      // The wizard never sends an identifier, so Core has nothing to reject.
      if (!result.ok) {
        throw new Error("Failed to create project");
      }
      const { projectId, project } = result.value;

      if (creationSource) {
        track("Project created", {
          source: creationSource,
          variant: "wizard",
        });
      }

      if (normalizedWebsite) {
        setCreatedProjectId(projectId);
        storeCreatedProject(project);
        return;
      }

      onSuccess?.(projectId, trimmedName, project);
      onOpenChange(false);
    } catch (error) {
      console.error("Failed to create project", error);
      toast.error(t("Detail.errors.create"));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        data-testid="create-project-wizard"
        onCloseAutoFocus={onCloseAutoFocus}
        className="bg-background top-0 left-0 grid h-dvh max-h-none w-full max-w-none! translate-x-0 translate-y-0 grid-rows-[auto_1fr_auto] gap-0 overflow-hidden rounded-none border-0 p-0 sm:top-[50%] sm:left-[50%] sm:h-[720px] sm:max-h-[92dvh] sm:w-[calc(100vw-4rem)] sm:max-w-2xl! sm:translate-x-[-50%] sm:translate-y-[-50%] sm:rounded-2xl sm:border [&>button]:top-5 [&>button]:right-5 sm:[&>button]:top-6 sm:[&>button]:right-6"
      >
        <DialogTitle className="sr-only">{t("Wizard.title")}</DialogTitle>
        <DialogDescription className="sr-only">
          {t("Wizard.briefing.subtitle")}
        </DialogDescription>

        <div className="relative flex items-center px-6 py-5 sm:px-8 sm:py-6">
          <div className="absolute inset-x-0 top-0 flex h-[3px] gap-1">
            {Array.from({ length: SETUP_STEPS }).map((_, index) => (
              <span
                key={index}
                className="bg-border h-full flex-1 overflow-hidden"
              >
                <span
                  className={cn(
                    "bg-primary block size-full origin-left transition-transform duration-200 ease-out motion-reduce:transition-none",
                    index <= (isBrandStep ? SETUP_STEPS : step)
                      ? "scale-x-100"
                      : "scale-x-0",
                  )}
                />
              </span>
            ))}
          </div>
          <span className="text-muted-foreground text-2xs font-medium tracking-[0.16em] tabular-nums">
            {t("Wizard.stepLabel", {
              current: String(isBrandStep ? SETUP_STEPS : step + 1).padStart(
                2,
                "0",
              ),
              total: String(SETUP_STEPS).padStart(2, "0"),
            })}
          </span>
        </div>

        <div className="app-scrollbar flex min-h-0 flex-col overflow-y-auto px-6 py-6 sm:px-16">
          <div
            key={isBrandStep ? "brand" : step}
            className="animate-in fade-in-0 slide-in-from-bottom-1 my-auto w-full duration-200 ease-out motion-reduce:animate-none"
          >
            {isBrandStep && createdProjectId && normalizedWebsite ? (
              <ProjectBrandSetup
                projectId={createdProjectId}
                projectName={trimmedName}
                websiteUrl={normalizedWebsite}
                onBrandChange={handleBrandChange}
              />
            ) : null}

            {!isBrandStep && step === 0 ? (
              <div className="mx-auto w-full max-w-md text-center">
                <h2 className="text-2xl leading-[1.15] font-semibold tracking-[-0.02em] text-balance sm:text-3xl">
                  {t("Wizard.name.title")}
                </h2>
                <p className="text-muted-foreground mx-auto mt-3 max-w-[46ch] text-base leading-[1.6] text-balance">
                  {t("Wizard.name.subtitle")}
                </p>
                <div className="mt-10 space-y-4 text-left">
                  <div className="space-y-2">
                    <Label htmlFor="project-wizard-name">
                      {t("NewProject.name")}
                    </Label>
                    <Input
                      id="project-wizard-name"
                      autoFocus
                      maxLength={PROJECT_NAME_MAX_LENGTH}
                      placeholder={t("NewProject.namePlaceholder")}
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      disabled={isSubmitting}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="project-wizard-website">
                      {t("Wizard.name.websiteLabel")}
                    </Label>
                    <Input
                      id="project-wizard-website"
                      inputMode="url"
                      placeholder={t("Wizard.name.websitePlaceholder")}
                      value={website}
                      onChange={(event) => setWebsite(event.target.value)}
                      disabled={isSubmitting}
                      aria-invalid={!isWebsiteValid}
                    />
                    <p className="text-muted-foreground text-xs leading-relaxed">
                      {t("Wizard.name.websiteHint")}
                    </p>
                  </div>
                </div>
              </div>
            ) : null}

            {!isBrandStep && step === 1 ? (
              <div className="mx-auto flex min-h-0 w-full max-w-xl flex-col">
                <h2 className="text-center text-2xl leading-[1.15] font-semibold tracking-[-0.02em] text-balance sm:text-3xl">
                  {t("Wizard.briefing.title")}
                </h2>
                <p className="text-muted-foreground mx-auto mt-3 max-w-[46ch] text-center text-base leading-[1.6] text-balance">
                  {t("Wizard.briefing.subtitle")}
                </p>
                <ProjectBriefingField
                  className="mt-8"
                  value={briefing}
                  onChange={setBriefing}
                  disabled={isSubmitting}
                  autoFocus
                />
              </div>
            ) : null}

            {!isBrandStep && step === 2 ? (
              <div className="mx-auto w-full max-w-xl">
                <h2 className="text-center text-2xl leading-[1.15] font-semibold tracking-[-0.02em] text-balance sm:text-3xl">
                  {t("Wizard.review.title")}
                </h2>
                <p className="text-muted-foreground mx-auto mt-3 max-w-[46ch] text-center text-base leading-[1.6] text-balance">
                  {t("Wizard.review.subtitle")}
                </p>

                <dl className="mt-8 space-y-5 text-left">
                  <div className="space-y-1.5">
                    <dt className="text-muted-foreground text-xs font-medium">
                      {t("Wizard.review.nameLabel")}
                    </dt>
                    <dd className="text-sm font-medium">{trimmedName}</dd>
                  </div>
                  <div className="space-y-1.5">
                    <dt className="text-muted-foreground text-xs font-medium">
                      {t("Wizard.review.websiteLabel")}
                    </dt>
                    <dd className="text-muted-foreground text-sm">
                      {normalizedWebsite ?? t("Wizard.review.emptyWebsite")}
                    </dd>
                  </div>
                  <div className="space-y-1.5">
                    <dt className="text-muted-foreground text-xs font-medium">
                      {t("Wizard.review.briefingLabel")}
                    </dt>
                    <dd>
                      {briefing.trim() ? (
                        <p className="app-scrollbar text-foreground max-h-40 overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed">
                          {briefing.trim()}
                        </p>
                      ) : (
                        <p className="text-muted-foreground text-sm">
                          {t("Wizard.review.emptyBriefing")}
                        </p>
                      )}
                    </dd>
                  </div>
                </dl>

                <p className="text-muted-foreground mt-8 text-sm leading-relaxed">
                  {t("Wizard.review.contextNote")}
                </p>
              </div>
            ) : null}
          </div>
        </div>

        <div className="bg-background flex items-center justify-between gap-3 px-6 py-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-8 sm:py-6 sm:pb-6">
          {isBrandStep ? (
            <>
              <div />
              <Button
                type="button"
                variant="primary"
                size="lg"
                className="h-11 px-6"
                onClick={completeCreatedProject}
              >
                {t("Wizard.nav.openProject")}
              </Button>
            </>
          ) : (
            <>
              {step > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  className="text-muted-foreground h-11 px-4"
                  onClick={() => setStep((current) => current - 1)}
                  disabled={isSubmitting}
                >
                  <ArrowLeft className="size-4" />
                  {t("Wizard.nav.back")}
                </Button>
              ) : (
                <div />
              )}

              {step < 2 ? (
                <Button
                  type="button"
                  variant="primary"
                  size="lg"
                  className="h-11 px-6"
                  disabled={step === 0 && !canContinueFromName}
                  onClick={() => {
                    // Freeze what the user saw. A late suggestion must never reach the review step.
                    if (step === 0) {
                      setWebsite(website);
                      setName(name);
                    }
                    setStep((current) => current + 1);
                  }}
                >
                  {t("Wizard.nav.next")}
                  <ArrowRight className="size-4" />
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="primary"
                  size="lg"
                  className="h-11 px-6"
                  disabled={!canContinueFromName}
                  loading={isSubmitting}
                  onClick={() => void handleCreate()}
                >
                  {t("Wizard.nav.create")}
                </Button>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
