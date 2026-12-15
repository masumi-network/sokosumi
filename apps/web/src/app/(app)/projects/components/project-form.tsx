"use client";

import {
  isEmptyOrValidWebsiteUrl,
  isValidProjectIdentifier,
  normalizeWebsiteUrl,
  PROJECT_IDENTIFIER_MAX_LENGTH,
  sanitizeProjectIdentifier,
} from "@sokosumi/utils";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";

import { ProjectBrandSetup } from "@/app/projects/components/project-brand-setup";
import { ProjectBriefingField } from "@/app/projects/components/project-briefing-field";
import { PROJECT_NAME_MAX_LENGTH } from "@/app/projects/project-briefing";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { updateProject } from "@/lib/actions/project/action";

export interface ProjectFormLabels {
  name: string;
  namePlaceholder: string;
  submit: string;
  error: string;
}

interface ProjectFormInitialValues {
  name: string;
  identifier?: string | null;
  briefing?: string | null;
  websiteUrl?: string | null;
}

interface ProjectFormProps {
  labels: ProjectFormLabels;
  projectId: string;
  initialValues: ProjectFormInitialValues;
  onSuccess: () => void;
  onSubmittingChange?: (isSubmitting: boolean) => void;
}

export function ProjectForm({
  labels,
  projectId,
  initialValues,
  onSuccess,
  onSubmittingChange,
}: ProjectFormProps) {
  const t = useTranslations("App.Projects");
  const [name, setName] = useState(initialValues.name ?? "");
  const [identifier, setIdentifier] = useState(initialValues.identifier ?? "");
  const [isIdentifierTaken, setIsIdentifierTaken] = useState(false);
  const [website, setWebsite] = useState(initialValues.websiteUrl ?? "");
  const [briefing, setBriefing] = useState(initialValues.briefing ?? "");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [brandSetupUrl, setBrandSetupUrl] = useState<string | null>(null);
  const isWebsiteValid = isEmptyOrValidWebsiteUrl(website);
  // A saved identifier cannot be cleared: Core has no way to null it.
  const isIdentifierRequired = Boolean(initialValues.identifier);
  const isIdentifierValid = identifier
    ? isValidProjectIdentifier(identifier)
    : !isIdentifierRequired;
  const identifierError = isIdentifierTaken
    ? t("Wizard.name.identifierTaken")
    : identifier && !isIdentifierValid
      ? t("Wizard.name.identifierInvalid")
      : null;
  const isFormInvalid =
    !name.trim() || !isWebsiteValid || !isIdentifierValid || isIdentifierTaken;

  function updateSubmitting(nextIsSubmitting: boolean) {
    setIsSubmitting(nextIsSubmitting);
    onSubmittingChange?.(nextIsSubmitting);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isFormInvalid || isSubmitting) return;

    updateSubmitting(true);
    try {
      const trimmedName = name.trim();
      const normalizedWebsite = normalizeWebsiteUrl(website);
      const previousWebsite = initialValues.websiteUrl ?? null;
      const input = {
        name: trimmedName,
        ...(identifier ? { identifier } : {}),
        briefing: briefing.trim() || null,
        websiteUrl: normalizedWebsite,
      };

      const result = await updateProject({ projectId, ...input });

      if (!result.ok) {
        if (result.error.kind === "identifier_taken") {
          setIsIdentifierTaken(true);
        }
        return;
      }

      const websiteChanged = normalizedWebsite !== previousWebsite;
      if (normalizedWebsite && websiteChanged) {
        setBrandSetupUrl(normalizedWebsite);
        return;
      }

      onSuccess();
    } catch (error) {
      console.error("Failed to save project", error);
      toast.error(labels.error);
    } finally {
      updateSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
      <section className="flex min-h-0 flex-1 flex-col">
        <div className="app-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto space-y-4 px-6 py-5">
          {brandSetupUrl ? (
            <div className="py-6">
              <ProjectBrandSetup
                projectId={projectId}
                projectName={name.trim()}
                websiteUrl={brandSetupUrl}
              />
            </div>
          ) : (
            <>
              <div className="space-y-2">
                <Label htmlFor="project-name">{labels.name}</Label>
                <Input
                  id="project-name"
                  maxLength={PROJECT_NAME_MAX_LENGTH}
                  placeholder={labels.namePlaceholder}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  disabled={isSubmitting}
                  autoFocus
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="project-identifier">
                  {t("Wizard.name.identifierLabel")}
                </Label>
                <Input
                  id="project-identifier"
                  maxLength={PROJECT_IDENTIFIER_MAX_LENGTH}
                  autoCapitalize="characters"
                  autoComplete="off"
                  spellCheck={false}
                  value={identifier}
                  onChange={(event) => {
                    setIdentifier(
                      sanitizeProjectIdentifier(event.target.value),
                    );
                    setIsIdentifierTaken(false);
                  }}
                  disabled={isSubmitting}
                  aria-invalid={Boolean(identifierError)}
                  aria-describedby="project-identifier-hint"
                  className="font-mono uppercase"
                />
                <p
                  id="project-identifier-hint"
                  role={identifierError ? "alert" : undefined}
                  className={
                    identifierError
                      ? "text-destructive text-xs leading-relaxed"
                      : "text-muted-foreground text-xs leading-relaxed"
                  }
                >
                  {identifierError ??
                    t("Wizard.name.identifierHint", {
                      example: `${isValidProjectIdentifier(identifier) ? identifier : "SOK"}-123`,
                    })}
                </p>
              </div>

              <div className="space-y-2">
                <Label htmlFor="project-website">
                  {t("Wizard.name.websiteLabel")}
                </Label>
                <Input
                  id="project-website"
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

              <ProjectBriefingField
                value={briefing}
                onChange={setBriefing}
                disabled={isSubmitting}
              />
            </>
          )}
        </div>

        <div className="flex shrink-0 justify-end gap-3 border-t px-6 py-4">
          {brandSetupUrl ? (
            <Button type="button" onClick={onSuccess}>
              {t("Wizard.nav.openProject")}
            </Button>
          ) : (
            <Button
              type="submit"
              disabled={isFormInvalid}
              loading={isSubmitting}
            >
              {labels.submit}
            </Button>
          )}
        </div>
      </section>
    </form>
  );
}

// CI timing probe for #9608; do not merge.
