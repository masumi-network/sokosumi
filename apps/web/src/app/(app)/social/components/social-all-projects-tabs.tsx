"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import {
  SOCIAL_TABS,
  type SocialTab,
} from "@/app/projects/components/social-posts/constants";
import { SocialLoadError } from "@/app/projects/components/social-posts/social-load-error";
import { SocialPostStatistics } from "@/app/projects/components/social-posts/social-post-statistics";
import {
  SocialTabTrigger,
  useSocialTab,
} from "@/app/projects/components/social-posts/social-tab-trigger";
import { PageHeader } from "@/components/page-header";
import { SearchablePageContent } from "@/components/searchable-page-content";
import {
  SEGMENTED_TABS_LIST_CLASS_NAME,
  Tabs,
  TabsContent,
  TabsList,
} from "@/components/ui/tabs";

import { SocialAccountsProjectPrompt } from "./social-accounts-project-prompt";

function isSocialTab(value: string): value is SocialTab {
  return SOCIAL_TABS.some((candidate) => candidate === value);
}

/**
 * Social's header and tabs on the all-projects view, the same a project gets.
 *
 * The calendar, Needs attention and Performance span every project. Drafts
 * and accounts belong to one project, so those tabs ask for one rather than disappear.
 */
export function SocialAllProjectsTabs({
  actions,
  searchField,
  attention,
  attentionCount = 0,
  calendar,
  notice,
  projectFailed = false,
  title,
  workspaceId,
}: {
  actions: React.ReactNode;
  searchField?: React.ReactNode;
  /** Every project's failed, missed and waiting-for-approval posts. */
  attention: React.ReactNode;
  /** How many of them, as the tab shows it (`50+` when there are more). */
  attentionCount?: number | string;
  calendar: React.ReactNode;
  /** Why the scoped project could not be opened, when it could not. */
  notice?: string;
  /**
   * The scoped project failed to load (not "it is gone"). A slim banner offers
   * a retry above the tabs that need a project; Performance and Needs
   * attention span every project.
   */
  projectFailed?: boolean;
  title: string;
  workspaceId: string;
}) {
  const t = useTranslations("App.Projects.SocialPosts");
  const [tabParam, setTabParam] = useSocialTab();
  const tab = tabParam ?? "calendar";
  // The one header stays mounted across tabs, so a tab keeps its focus; the
  // project list of Drafts and Accounts puts its controls in here.
  const [pickerSlot, setPickerSlot] = useState<HTMLElement | null>(null);

  return (
    <Tabs
      className="gap-0"
      data-testid="social-all-projects-tabs"
      value={tab}
      onValueChange={(value) => {
        if (!isSocialTab(value)) return;
        // The first tab is the default, so it keeps the URL clean.
        void setTabParam(value === "calendar" ? null : value);
      }}
    >
      <PageHeader
        title={title}
        tabs={
          <TabsList
            aria-label={t("title")}
            className={SEGMENTED_TABS_LIST_CLASS_NAME}
          >
            {SOCIAL_TABS.map((candidate) => (
              <SocialTabTrigger
                alert={candidate === "attention" && Boolean(attentionCount)}
                count={
                  candidate === "attention" && attentionCount
                    ? String(attentionCount)
                    : null
                }
                key={candidate}
                label={t(`sections.${candidate}`)}
                tab={candidate}
              />
            ))}
          </TabsList>
        }
        actions={actions}
        search={
          tab === "calendar" || tab === "attention" ? (
            searchField
          ) : tab === "statistics" ? null : (
            <div className="contents" ref={setPickerSlot} />
          )
        }
      />

      {projectFailed && tab !== "statistics" && tab !== "attention" ? (
        <div className="mb-4">
          <SocialLoadError
            data-testid="social-project-load-error"
            kind="project"
            variant="banner"
          />
        </div>
      ) : null}

      <TabsContent className="space-y-4" value="calendar">
        {/* The calendar shows every project's posts as they are; picking a
            project is asked for where it is needed, on the other tabs.
            Not `notFound()` for a lost id: it came from a switchable scope,
            not from the path, so the repair is to pick another project. */}
        {notice ? (
          <SocialAccountsProjectPrompt compact notice={notice} />
        ) : null}
        {calendar}
      </TabsContent>
      <TabsContent value="drafts">
        <SocialAccountsProjectPrompt kind="drafts" headerSlot={pickerSlot} />
      </TabsContent>
      <TabsContent value="attention">{attention}</TabsContent>
      <TabsContent value="statistics">
        <SearchablePageContent>
          <SocialPostStatistics workspaceId={workspaceId} />
        </SearchablePageContent>
      </TabsContent>
      <TabsContent value="accounts">
        <SocialAccountsProjectPrompt notice={notice} headerSlot={pickerSlot} />
      </TabsContent>
    </Tabs>
  );
}
