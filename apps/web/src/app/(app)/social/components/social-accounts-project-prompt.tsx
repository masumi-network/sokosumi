"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { ProjectScopeRequired } from "@/app/components/project-scope/project-scope-required";
import { useProjectScope } from "@/app/components/project-scope/use-project-scope";
import { LIST_BOX_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";

const NEED_PROJECT_COPY = {
  accounts: "accountsNeedProject",
  drafts: "draftsNeedProject",
} as const;

interface SocialAccountsProjectPromptProps {
  kind?: keyof typeof NEED_PROJECT_COPY;
  notice?: string;
  /** Where the page's header takes New project and the project search. */
  headerSlot?: HTMLElement | null;
  /** One line with a button, above a view that works without a project. */
  compact?: boolean;
}

/**
 * Project-owned accounts and drafts list the workspace's projects to choose
 * from, as every project-only page does.
 */
export function SocialAccountsProjectPrompt({
  kind = "accounts",
  notice,
  headerSlot,
  compact = false,
}: SocialAccountsProjectPromptProps) {
  const copy = NEED_PROJECT_COPY[kind];
  const t = useTranslations("App.Social");
  const router = useRouter();
  const { switchHref } = useProjectScope();

  const body = notice ?? t(`${copy}.body`);
  const onSelect = (nextProjectId: string) => {
    // Scope switching resets page filters. Keep the tab that asked for a project.
    router.push(`${switchHref(nextProjectId)}&tab=${kind}`);
  };

  if (compact) {
    return (
      <div
        className={cn(
          LIST_BOX_CLASS,
          "flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between",
        )}
        data-testid="social-no-project"
      >
        <p className="text-sm text-pretty">{body}</p>
        <ProjectScopeRequired
          body={body}
          onSelect={onSelect}
          variant="action"
        />
      </div>
    );
  }

  return (
    <ProjectScopeRequired
      body={body}
      onSelect={onSelect}
      headerSlot={headerSlot}
      page="social"
      testId="social-no-project"
    />
  );
}
