"use client";

import {
  type SokoBotDailyStats,
  type SokoBotInstalledSkill,
  type SokoBotIntegrations,
  type SokoBotMcpServer,
  type SokoBotSecret,
  SokoBotStatus,
  type SokoBotUsage,
  type SokoBotVersion,
} from "@sokosumi/core-client";
import { SOKO_BOT_SYSTEM_SCHEDULES } from "@sokosumi/soko-bot";
import { ArrowLeft, MessageSquare, ShieldCheck } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useQueryState } from "nuqs";
import {
  type ReactNode,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { ensureSokoBotDirectRoomAction } from "@/app/chat/actions";
import { AdAccountsSection } from "@/app/personal-assistant/components/ad-accounts-section";
import { formatTaskScheduleTime } from "@/app/tasks/utils/task-schedule-view";
import { AgentsPageHeader } from "@/components/agents/directory/agents-page";
import {
  AGENTS_BACK_LINK_CLASS,
  AGENTS_PAGE_CLASS,
} from "@/components/agents/directory/agents-page-classes";
import { BackLink } from "@/components/back-link";
import { CmoProjectBanner } from "@/components/cmo-project-banner";
import { LoadErrorState } from "@/components/common/load-error-state";
import Markdown from "@/components/markdown";
import { useChatAvatarState } from "@/components/soko-bot/avatar-state";
import { SokoBotStatusBadge } from "@/components/soko-bot/soko-bot-badges";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useFocusWhen } from "@/hooks/effects/use-focus-when";
import { useScrollIntoViewWhen } from "@/hooks/effects/use-scroll-into-view-when";
import { useSokoBotIntegrationOutcomeToast } from "@/hooks/effects/use-soko-bot-integration-outcome-toast";
import type { ChatSchedule, SokoBotChatState } from "@/lib/soko-bot/chat-state";
import { sokoBotConsoleRoute } from "@/lib/soko-bot/constants";
import { describeSchedule } from "@/lib/soko-bot/describe-cron";
import type { BotAdAccount } from "@/lib/soko-bot/load-bot-ad-accounts";
import { memoryForOwner } from "@/lib/soko-bot/memory-evidence";
import { cn } from "@/lib/utils";
import { ArchiveSokoBotButton } from "../archive-soko-bot-button.client";
import {
  AssistantImageContext,
  AssistantSeedContext,
} from "../chat/assistant-avatar";
import { orderedTurns } from "../chat/timeline";
import { useSokoBotState } from "../chat/use-soko-bot-state";
import { DeleteSokoBotButton } from "../delete-soko-bot-button.client";
import { FollowBoardToggle } from "../follow-board-toggle.client";
import { HowItWorks } from "../how-it-works";
import { MailAutoReadToggle } from "../mail-auto-read-toggle.client";
import { McpServersSection } from "../mcp-servers-section.client";
import { ProactiveSettings } from "../proactive-settings.client";
import { RenameSokoBotForm } from "../rename-soko-bot-form.client";
import { ResetMemoryButton } from "../reset-memory-button.client";
import { ScheduleForm } from "../schedule-form.client";
import { ScheduleRowActions } from "../schedule-row-actions.client";
import { ShellSetupSection } from "../shell-setup-section.client";
import { SkillsSection } from "../skills-section.client";
import { SokoBotTargetContext } from "../soko-bot-target";
import { TeamStandupToggle } from "../team-standup-toggle.client";
import { ActivityList } from "./activity-list.client";
import { AutomationChecks } from "./automation-checks";
import { BotProfileAvatar } from "./bot-profile-avatar.client";
import { DailyStats } from "./daily-stats";
import { MeetingsCard } from "./meetings-card.client";
import { ToolConnectors } from "./tool-connectors.client";
import { UsageSummary } from "./usage-summary";

/** Loaded when the owner opens it: it carries the 16 traced animals. */
const AvatarStudioDialog = dynamic(
  () =>
    import("../avatar-studio.client").then((m) => ({
      default: m.AvatarStudioDialog,
    })),
  { ssr: false },
);

/** One section of the page: the Agents page's headline over its holder. */
function HolderSection({
  title,
  description,
  aside,
  stackAsideOnPhone = false,
  children,
}: {
  title: string;
  description?: string;
  aside?: ReactNode;
  /** Below `md` the aside goes under the description instead of squeezing it. */
  stackAsideOnPhone?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-4">
      <div
        className={cn(
          "flex items-end justify-between gap-3 px-1",
          stackAsideOnPhone &&
            "max-md:flex-col max-md:items-start max-md:gap-2",
        )}
      >
        <div className="min-w-0 space-y-1">
          <h2 className="text-foreground text-lg font-semibold tracking-tight">
            {title}
          </h2>
          {description ? (
            <p className="text-muted-foreground text-sm text-pretty">
              {description}
            </p>
          ) : null}
        </div>
        {aside ? <div className="shrink-0">{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}

/**
 * One schedule: name, when, what it does and when it runs next. A built-in
 * rhythm says what it does in a line; the bot's own schedules show their prompt.
 * A chat card's "View in schedules" (`?schedule=<id>`) lands on its row:
 * scrolled to, focused for keyboard and screen reader users, highlighted.
 */
function ScheduleRow({
  schedule,
  readOnly,
  focused,
}: {
  schedule: ChatSchedule;
  readOnly: boolean;
  focused: boolean;
}) {
  const row = useRef<HTMLLIElement>(null);
  useScrollIntoViewWhen(row, focused, {
    block: "center",
    behavior: "smooth",
    respectReducedMotion: true,
  });
  useFocusWhen(row, focused, { preventScroll: true });
  const t = useTranslations("App.SokoBot");
  const format = useFormatter();
  // A built-in rewritten into another job before Core refused that (Joseph's
  // end-of-day, 2026-11-08) is described by what it does now, untagged.
  const rhythm = schedule.systemKey
    ? SOKO_BOT_SYSTEM_SCHEDULES.find(
        (entry) =>
          entry.key === schedule.systemKey && entry.name === schedule.name,
      )
    : undefined;
  // Next run reads on the schedule's own clock, as its rule above does; the
  // viewer's clock follows only when it reads differently.
  const nextRun = formatTaskScheduleTime(
    new Date(schedule.nextRunAt),
    schedule.timezone,
    format,
  );
  // A schedule being deleted leaves the list at once and comes back when
  // the delete fails.
  const [removed, setRemoved] = useState(false);
  if (removed) return null;
  return (
    <li
      ref={row}
      tabIndex={focused ? -1 : undefined}
      aria-current={focused || undefined}
      className={cn(
        "space-y-1.5 px-3 py-3 outline-none",
        // The list sits on the gray holder, so the row turns white and
        // takes the outline a focused connector card has.
        focused && "bg-background ring-foreground rounded-md ring-2 ring-inset",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          {/* Wraps: on a phone the controls leave room for a few letters. */}
          <p className="text-sm font-medium wrap-anywhere">
            {schedule.name}
            {rhythm ? (
              <span className="text-muted-foreground ml-1.5 text-2xs whitespace-nowrap">
                {t("Schedules.builtIn")}
              </span>
            ) : null}
          </p>
          <p
            className="text-muted-foreground text-xs"
            title={`${schedule.cronExpression} · ${schedule.timezone}`}
          >
            {describeSchedule(schedule)}
          </p>
        </div>
        {readOnly ? null : (
          <ScheduleRowActions
            scheduleId={schedule.id}
            name={schedule.name}
            enabled={schedule.enabled}
            deletable={!schedule.systemKey}
            onRemovedChange={setRemoved}
          />
        )}
      </div>
      <p className="text-muted-foreground line-clamp-2 text-xs">
        {rhythm?.description ?? schedule.prompt}
      </p>
      <p className="text-muted-foreground text-xs">
        {/* A switched-off schedule has no next run; "Next disabled" read as broken. */}
        {schedule.enabled ? (
          <>
            {t("Schedules.nextRun")}{" "}
            <span className="text-foreground tabular-nums">
              {nextRun.schedule}
            </span>
            {nextRun.local ? (
              <> {t("Schedules.yourTime", { datetime: nextRun.local })}</>
            ) : null}
          </>
        ) : (
          t("Schedules.disabled")
        )}
        {schedule.consecutiveFailures > 0 ? (
          <span className="text-semantic-destructive ml-3 tabular-nums">
            {t("Schedules.failures")} {schedule.consecutiveFailures}
          </span>
        ) : null}
      </p>
    </li>
  );
}

function HolderPanel({ children }: { children: ReactNode }) {
  return (
    <div className={HOLDER_CLASS}>
      <div className={cn(HOLDER_ITEM_CLASS, "p-4")}>{children}</div>
    </div>
  );
}

export interface SokoBotConsoleProps {
  initialState: SokoBotChatState;
  userName: string | null;
  userImageUrl: string | null;
  /** Turn to scroll to / highlight (from a chat "review approval" link). */
  focusTurnId: string | null;
  /** The agent version this bot runs: skills and tool allowlist. */
  version: SokoBotVersion | null;
  installedSkills: SokoBotInstalledSkill[];
  stats: SokoBotDailyStats | null;
  usage: SokoBotUsage | null;
  integrations: SokoBotIntegrations | null;
  adminHref: string | null;
  /** An app a bot's connect link asked for, searched and marked in Tools. */
  connectProvider: string | null;
  /** Outcome of an OAuth round-trip we just returned from, if any. */
  integrationOutcome: string | null;
  /** The bot lives in an organization workspace, so the organization pays. */
  paidByOrganization: boolean;
  /** The project or workspace bot shown; null for the caller's own bot. */
  botId: string | null;
  /** Core's `viewerCanManage`: archive, delete and memory reset. */
  canManage: boolean;
  /**
   * Cuso's CMO Project, or null for any other bot. CMO runs Cuso, so his
   * name, schedules, memory and proactivity change only there (ADR 0066);
   * chat stays open.
   */
  cmoProjectId?: string | null;
  /** A shared bot's room, which every member shares; null for one's own. */
  sharedRoomId: string | null;
  /**
   * Project ad accounts the bot uses, and a shared bot's Project for the
   * empty state's link; null without the Social beta.
   */
  ads: { accounts: BotAdAccount[]; projectId: string | null } | null;
  /**
   * The caller's own bot's MCP servers, setup commands and saved keys
   * (ADR 0074); null on a shared bot or outside Advanced.
   */
  ownTools?: {
    mcpServers: SokoBotMcpServer[];
    setupCommands: string[];
    secrets: SokoBotSecret[];
  } | null;
}

/**
 * Core renders a section with nothing in it as "- None" (`renderSokoBotMemory`
 * in @sokosumi/soko-bot), so a new bot's memory is five headings over "None".
 * Any other list entry is something it actually keeps in mind.
 */
function hasMemoryEntries(markdown: string): boolean {
  return /^- (?!None$)/m.test(markdown);
}

/**
 * The assistant's console: what it is waiting on, what it did, what it runs
 * on a schedule, what it remembers, and how much it may do alone. Talking to
 * it happens in chat (its direct room), not here.
 */
export function SokoBotConsole({
  initialState,
  userName,
  userImageUrl,
  focusTurnId,
  version,
  installedSkills,
  stats,
  usage,
  integrations,
  adminHref,
  connectProvider,
  integrationOutcome,
  paidByOrganization,
  botId,
  canManage: viewerCanManage,
  cmoProjectId = null,
  sharedRoomId,
  ads,
  ownTools = null,
}: SokoBotConsoleProps) {
  const isCuso = cmoProjectId !== null;
  const canManage = viewerCanManage && !isCuso;
  const consoleRoute = sokoBotConsoleRoute(botId);
  const t = useTranslations("App.SokoBot");
  const adsBlock = ads ? (
    <AdAccountsSection accounts={ads.accounts} botProjectId={ads.projectId} />
  ) : null;
  // Status is the default view; everything an owner rarely touches sits behind
  // Advanced so the page opens on what the assistant is actually doing.
  // shallow: false so flipping Advanced re-runs the server component, which is
  // what fetches the skills and integrations that view needs.
  const [view, setView] = useQueryState("view", { shallow: false });
  const [focusScheduleId] = useQueryState("schedule");
  const isAdvanced = view === "advanced" || focusTurnId !== null;
  const format = useFormatter();
  const router = useRouter();
  const { state, refresh } = useSokoBotState(initialState, botId);
  useSokoBotIntegrationOutcomeToast({
    integrationOutcome,
    router,
    t,
    consoleRoute,
  });
  const { bot } = state;
  const botName = bot.name?.trim() || t("Chat.defaultName");
  // Same seed Core hands chat participants, so console and room match. Not
  // `botFaceSeed`: that derives a `defaultOrbSeed`, and Core's fallback is the
  // raw `orb:` id, so the two would draw different orbs for the same bot.
  const seed = bot.avatarSeed ?? `orb:${bot.userId ?? bot.id}`;
  const [isOpeningChat, startOpeningChat] = useTransition();
  // The page loads every section in one go, so Try again loads it again.
  const [isReloading, startReloading] = useTransition();
  const loadError = (section: "Connectors" | "Stats" | "Usage") => (
    <LoadErrorState
      description={t("Console.LoadError.help")}
      retrying={isReloading}
      retryLabel={t("Console.LoadError.retry")}
      title={t(`Console.LoadError.${section}`)}
      variant="banner"
      onRetry={() => startReloading(() => router.refresh())}
    />
  );
  const avatarState = useChatAvatarState(state);
  const [editingPicture, setEditingPicture] = useState(false);
  const editPictureButton = useRef<HTMLButtonElement>(null);
  // The dialog unmounts with `editingPicture`, so it never hands focus back:
  // return it to the edit button, not the page start.
  function setPictureDialogOpen(open: boolean) {
    if (open) {
      setEditingPicture(true);
      return;
    }
    flushSync(() => setEditingPicture(false));
    editPictureButton.current?.focus();
  }
  // A shared bot's `botId` is set; the personal bot's is not.
  const ownsBot = !botId;
  const turns = useMemo(() => orderedTurns(state).reverse(), [state]);

  function openChat() {
    if (botId) {
      // A shared bot has no direct room; everyone talks to it in its own.
      if (sharedRoomId) {
        router.push(`/chat/rooms/${encodeURIComponent(sharedRoomId)}`);
      } else toast.error(t("Console.openChatError"));
      return;
    }
    startOpeningChat(async () => {
      const result = await ensureSokoBotDirectRoomAction(bot.id);
      if (!result.ok || !result.value) {
        toast.error(t("Console.openChatError"));
        return;
      }
      router.push(`/chat/rooms/${encodeURIComponent(result.value.id)}`);
    });
  }

  return (
    <SokoBotTargetContext.Provider value={botId}>
      <AssistantSeedContext.Provider value={seed}>
        <AssistantImageContext.Provider value={bot.avatarImageUrl}>
          <div className={AGENTS_PAGE_CLASS}>
            {cmoProjectId ? (
              <CmoProjectBanner projectId={cmoProjectId} />
            ) : null}
            <div className="flex flex-col gap-4">
              <BackLink href="/agents" className={AGENTS_BACK_LINK_CLASS}>
                <ArrowLeft aria-hidden className="size-4" />
                {t("Console.back")}
              </BackLink>
              <AgentsPageHeader
                leading={
                  <BotProfileAvatar
                    name={botName}
                    seed={seed}
                    imageUrl={bot.avatarImageUrl}
                    avatarCode={bot.avatarCode}
                    avatarState={avatarState}
                    // Only the owner changes their own bot's picture here;
                    // shared bots get theirs from admin.
                    onEdit={ownsBot ? () => setPictureDialogOpen(true) : null}
                    editRef={editPictureButton}
                  />
                }
                title={botName}
                subtitle={
                  <>
                    <SokoBotStatusBadge status={bot.status} />
                    {version ? (
                      <span
                        className="bg-muted text-muted-foreground inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs tabular-nums"
                        title={`${version.name} · ${version.model}\n${version.summary}`}
                      >
                        <span className="text-foreground font-medium">
                          {version.id}
                        </span>
                        <span aria-hidden>·</span>
                        <span className="max-w-[16rem] truncate">
                          {version.model.replace(/^[a-z]+\//, "")}
                        </span>
                        {version.inferenceRegion ? (
                          <span className="bg-muted text-foreground rounded px-1">
                            {version.inferenceRegion}
                          </span>
                        ) : null}
                      </span>
                    ) : null}
                    {bot.lastActivityAt ? (
                      <span
                        className="text-sm tabular-nums"
                        suppressHydrationWarning
                      >
                        {t("Console.lastActivity", {
                          time: format.relativeTime(
                            new Date(bot.lastActivityAt),
                            new Date(),
                          ),
                        })}
                      </span>
                    ) : null}
                  </>
                }
                actions={
                  <>
                    <div className="flex h-8 items-center gap-2 rounded-md border px-3">
                      <Switch
                        id="soko-bot-advanced"
                        checked={isAdvanced}
                        onCheckedChange={(checked) => {
                          if (!checked && focusTurnId)
                            router.replace(consoleRoute);
                          else setView(checked ? "advanced" : null);
                        }}
                      />
                      <Label
                        htmlFor="soko-bot-advanced"
                        className="cursor-pointer text-sm whitespace-nowrap"
                      >
                        {t("Console.views.advanced")}
                      </Label>
                    </div>
                    {adminHref ? (
                      <Button variant="outline" size="sm" asChild>
                        {/* The admin view loads 50 turns in full; only on click. */}
                        <Link href={adminHref} prefetch={false}>
                          <ShieldCheck aria-hidden />
                          {t("Console.adminView")}
                        </Link>
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      onClick={openChat}
                      loading={isOpeningChat}
                    >
                      <MessageSquare aria-hidden />
                      {t("Console.openChat")}
                    </Button>
                  </>
                }
              />
              {ownsBot && editingPicture ? (
                <AvatarStudioDialog
                  open
                  onOpenChange={setPictureDialogOpen}
                  initialCode={bot.avatarCode ?? null}
                  onSaved={refresh}
                />
              ) : null}
              {bot.status === SokoBotStatus.ERROR ? (
                <p className="text-destructive px-1 text-sm text-pretty">
                  {t("Console.lastTurnFailed", { name: botName })}
                </p>
              ) : null}
            </div>

            {isAdvanced ? (
              <div className="flex flex-col gap-12">
                <HolderSection
                  title={t("Console.activityTitle")}
                  description={t("Console.activityDescription")}
                >
                  <HolderPanel>
                    {turns.length === 0 ? (
                      <p className="text-muted-foreground text-sm">
                        {t("Console.activityEmpty")}
                      </p>
                    ) : (
                      <ActivityList
                        turns={turns}
                        focusTurnId={focusTurnId}
                        userImageUrl={userImageUrl}
                        userName={userName}
                        onDecisionResolved={refresh}
                      />
                    )}
                  </HolderPanel>
                </HolderSection>
                {stats ? (
                  <HolderSection
                    title={t("Console.Automation.title")}
                    description={t("Console.Automation.description")}
                  >
                    <HolderPanel>
                      <AutomationChecks checks={stats.checks} />
                    </HolderPanel>
                  </HolderSection>
                ) : null}
                <HolderSection
                  title={t("Memory.title")}
                  description={t("Memory.description")}
                  aside={canManage ? <ResetMemoryButton /> : null}
                >
                  <HolderPanel>
                    {bot.memory && hasMemoryEntries(bot.memory.markdown) ? (
                      <div className="space-y-3">
                        <p className="text-muted-foreground text-xs">
                          {t("Memory.updated")}{" "}
                          <span className="text-foreground tabular-nums">
                            {format.dateTime(
                              new Date(bot.memory.createdAt),
                              "dateTimeMedium",
                            )}
                          </span>
                        </p>
                        {/* Focusable, so keyboard users can scroll a long memory. */}
                        <div
                          role="region"
                          aria-label={t("Memory.title")}
                          tabIndex={0}
                          className="app-scrollbar focus-visible:ring-ring max-h-96 overflow-y-auto rounded-sm outline-none focus-visible:ring-2"
                        >
                          <Markdown className="prose prose-sm dark:prose-invert max-w-none text-sm">
                            {memoryForOwner(bot.memory.markdown, (count) =>
                              t("Memory.confirmed", { count }),
                            )}
                          </Markdown>
                        </div>
                      </div>
                    ) : (
                      <p className="text-muted-foreground text-sm">
                        {t("Memory.empty")}
                      </p>
                    )}
                  </HolderPanel>
                </HolderSection>
                <HolderSection
                  title={t("Settings.title")}
                  description={t("Chat.chips.settingsDescription")}
                >
                  <HolderPanel>
                    <div className="space-y-5">
                      {canManage ? (
                        <RenameSokoBotForm initial={state.bot.name ?? ""} />
                      ) : null}
                      {isCuso ? null : (
                        <>
                          <ProactiveSettings
                            initial={{
                              paused: bot.proactivePaused,
                              dailyLimit: bot.proactiveDailyLimit,
                              dailyCreditCap: bot.dailyCreditCap,
                              timezone: bot.ingestTimezone,
                            }}
                            usedToday={stats?.proactive.usedToday ?? null}
                            paidByOrganization={paidByOrganization}
                          />
                          <FollowBoardToggle
                            initial={bot.followWholeBoard ?? false}
                          />
                          <TeamStandupToggle
                            initial={bot.joinsTeamStandup ?? true}
                            initialShareWorkContext={
                              bot.shareWorkContextInStandup ?? true
                            }
                            isPersonal={bot.userId !== null}
                          />
                          <MailAutoReadToggle
                            initial={bot.mailAutoRead ?? false}
                          />
                        </>
                      )}
                      {canManage ? (
                        <div className="space-y-2">
                          <p className="text-sm font-medium">
                            {t("Settings.archiveTitle")}
                          </p>
                          <p className="text-muted-foreground text-xs">
                            {botId
                              ? t("Settings.sharedArchiveDescription")
                              : t("Settings.archiveDescription")}
                          </p>
                          <div className="flex flex-wrap gap-2">
                            <ArchiveSokoBotButton />
                            <DeleteSokoBotButton
                              botName={state.bot.name ?? null}
                            />
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </HolderPanel>
                </HolderSection>
                {/* Core installs skills on the caller's own bot only. */}
                {botId ? null : (
                  <HolderSection
                    title={t("Console.skillsTitle")}
                    description={t("Console.skillsDescription")}
                  >
                    <HolderPanel>
                      <SkillsSection
                        version={version}
                        initialInstalled={installedSkills}
                      />
                    </HolderPanel>
                  </HolderSection>
                )}
                {ownTools ? (
                  <>
                    <HolderSection
                      title={t("Mcp.title")}
                      description={t("Mcp.description")}
                    >
                      <HolderPanel>
                        <McpServersSection
                          botId={state.bot.id}
                          initialServers={ownTools.mcpServers}
                        />
                      </HolderPanel>
                    </HolderSection>
                    <HolderSection
                      title={t("Shell.title")}
                      description={t("Shell.description")}
                    >
                      <HolderPanel>
                        <ShellSetupSection
                          botId={state.bot.id}
                          initialCommands={ownTools.setupCommands}
                          initialSecrets={ownTools.secrets}
                        />
                      </HolderPanel>
                    </HolderSection>
                  </>
                ) : null}
                {adsBlock ? (
                  <HolderSection
                    title={t("Ads.title")}
                    description={t("Ads.description")}
                  >
                    {adsBlock}
                  </HolderSection>
                ) : null}
                <HolderSection
                  title={t("HowItWorks.title")}
                  description={t("HowItWorks.description")}
                >
                  <HolderPanel>
                    <HowItWorks />
                  </HolderPanel>
                </HolderSection>
              </div>
            ) : (
              <div className="flex flex-col gap-12">
                <HolderSection
                  title={t("Console.Connectors.title")}
                  description={t("Console.Connectors.description")}
                  aside={
                    isCuso || !integrations?.configured ? null : (
                      <Link
                        href="/connections"
                        className="text-muted-foreground text-sm whitespace-nowrap underline"
                      >
                        {t("Integrations.manageInConnections")}
                      </Link>
                    )
                  }
                  stackAsideOnPhone
                >
                  {integrations ? (
                    <ToolConnectors
                      integrations={integrations}
                      focusProvider={connectProvider}
                      readOnly={isCuso}
                    />
                  ) : (
                    loadError("Connectors")
                  )}
                </HolderSection>
                {ownsBot && !isCuso ? (
                  <HolderSection
                    title={t("Meetings.title")}
                    description={t("Meetings.description")}
                  >
                    <HolderPanel>
                      <MeetingsCard initial={bot.meetingPrep} />
                    </HolderPanel>
                  </HolderSection>
                ) : null}
                <HolderSection
                  title={t("Schedules.title")}
                  description={t("Schedules.description")}
                  aside={
                    <span className="text-muted-foreground text-xs tabular-nums">
                      {t("Schedules.count", { count: bot.schedules.length })}
                    </span>
                  }
                >
                  <HolderPanel>
                    <div className="space-y-4">
                      {bot.schedules.length > 0 ? (
                        <ul className="divide-y rounded-md border">
                          {bot.schedules.map((schedule) => (
                            <ScheduleRow
                              key={schedule.id}
                              schedule={schedule}
                              readOnly={isCuso}
                              focused={schedule.id === focusScheduleId}
                            />
                          ))}
                        </ul>
                      ) : (
                        <p className="text-muted-foreground text-sm">
                          {t("Schedules.empty")}
                        </p>
                      )}
                      {isCuso ? null : (
                        <ScheduleForm timezone={bot.ingestTimezone} />
                      )}
                    </div>
                  </HolderPanel>
                </HolderSection>
                <HolderSection
                  title={t("Console.Stats.title")}
                  // The window comes with the stats, so a failed load has none.
                  description={
                    stats
                      ? t("Console.Stats.description", { days: stats.days })
                      : undefined
                  }
                >
                  {stats ? (
                    <HolderPanel>
                      <DailyStats stats={stats} />
                    </HolderPanel>
                  ) : (
                    loadError("Stats")
                  )}
                </HolderSection>
                <HolderSection
                  title={t("Console.Usage.title")}
                  description={t("Console.Usage.description")}
                >
                  {usage ? (
                    <HolderPanel>
                      <UsageSummary usage={usage} detailed />
                    </HolderPanel>
                  ) : (
                    loadError("Usage")
                  )}
                </HolderSection>
              </div>
            )}
          </div>
        </AssistantImageContext.Provider>
      </AssistantSeedContext.Provider>
    </SokoBotTargetContext.Provider>
  );
}
