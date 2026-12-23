"use client";

import type {
  AdminCmoReviewQueueItem,
  AdminCmoReviewQueueResponse,
  SocialPost,
} from "@sokosumi/core-client";
import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  PenLine,
  RefreshCw,
  RotateCcw,
  X,
} from "lucide-react";
import Image from "next/image";
import { useFormatter, useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { SocialPostProviderIcon } from "@/components/social-post-provider-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { useScheduledTimeout } from "@/hooks/effects/use-scheduled-timeout";
import {
  approveAdminCmoReviewPostAction,
  fetchAdminCmoReviewQueueAction,
  regenerateAdminCmoReviewPostAction,
  rewriteAdminCmoReviewPostAction,
} from "@/lib/actions/admin-cmo-review/action";
import { cn } from "@/lib/utils";

const PROVIDERS = [
  "linkedin",
  "x",
  "instagram",
  "facebook",
  "tiktok",
  "youtube",
] as const;

type ProviderKey = (typeof PROVIDERS)[number];
type RegenTarget = "copy" | "visual" | "both";
type CardMode = "review" | "rewrite" | "regenerate";
type SlideDirection = "right" | "left" | null;

function isKnownProvider(value: string): value is SocialPost["provider"] {
  return (PROVIDERS as readonly string[]).includes(value);
}

interface CmoReviewDeckProps {
  initialQueue: AdminCmoReviewQueueResponse;
}

export function CmoReviewDeck({ initialQueue }: CmoReviewDeckProps) {
  const t = useTranslations("App.Admin.CmoReview");
  const formatter = useFormatter();

  const [items, setItems] = useState<AdminCmoReviewQueueItem[]>(
    initialQueue.items,
  );
  const [totalPending, setTotalPending] = useState<number>(
    initialQueue.totalPending,
  );
  const [projects, setProjects] = useState(initialQueue.projects);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(
    null,
  );
  const [selectedProvider, setSelectedProvider] = useState<ProviderKey | null>(
    null,
  );
  const [reviewedCount, setReviewedCount] = useState<number>(0);

  const [mode, setMode] = useState<CardMode>("review");
  const [rewriteText, setRewriteText] = useState<string>("");
  const [regenNote, setRegenNote] = useState<string>("");
  const [regenTarget, setRegenTarget] = useState<RegenTarget>("both");
  const [slideDir, setSlideDir] = useState<SlideDirection>(null);

  const [isMutating, startMutation] = useTransition();
  const [isRefreshing, startRefresh] = useTransition();
  const slideTimer = useScheduledTimeout();
  const inFlightRef = useRef(false);
  const loadSeqRef = useRef(0);

  const current = items[0] ?? null;
  const remainingCount = Math.max(totalPending, items.length);

  function loadQueue(
    projectId: string | null,
    provider: ProviderKey | null,
    showToastOnError = true,
  ) {
    slideTimer.cancel();
    const seq = ++loadSeqRef.current;
    startRefresh(async () => {
      try {
        const result = await fetchAdminCmoReviewQueueAction({
          input: {
            limit: 50,
            ...(projectId ? { projectId } : {}),
            ...(provider ? { provider } : {}),
          },
        });
        if (seq !== loadSeqRef.current) return;
        if (!result.ok) {
          if (showToastOnError) {
            toast.error(result.error.message || t("loadFailed"));
          }
          return;
        }
        setItems(result.value.items);
        setTotalPending(result.value.totalPending);
        setProjects(result.value.projects);
        setMode("review");
        setSlideDir(null);
      } catch {
        if (seq !== loadSeqRef.current) return;
        if (showToastOnError) {
          toast.error(t("loadFailed"));
        }
      }
    });
  }

  function advanceCard(
    direction: "right" | "left",
    removedPostId: string,
    removedProjectId: string,
  ) {
    const remainingLocal = items.filter(
      (item) => item.id !== removedPostId,
    ).length;
    const shouldRefill = remainingLocal === 0 && totalPending > 1;
    const projectFilter = selectedProjectId;
    const providerFilter = selectedProvider;

    setSlideDir(direction);
    setMode("review");
    setRewriteText("");
    setRegenNote("");
    setRegenTarget("both");

    slideTimer.schedule(() => {
      setItems((prev) => prev.filter((item) => item.id !== removedPostId));
      setTotalPending((prev) => Math.max(0, prev - 1));
      setProjects((prev) =>
        prev
          .map((project) =>
            project.projectId === removedProjectId
              ? {
                  ...project,
                  pendingCount: Math.max(0, project.pendingCount - 1),
                }
              : project,
          )
          .filter((project) => project.pendingCount > 0),
      );
      setReviewedCount((prev) => prev + 1);
      setSlideDir(null);
      if (shouldRefill) {
        loadQueue(projectFilter, providerFilter, false);
      }
    }, 180);
  }

  function handleApprove() {
    if (!current || inFlightRef.current || isMutating || slideDir !== null) {
      return;
    }
    inFlightRef.current = true;
    const postId = current.id;
    const projectId = current.projectId;
    const seq = loadSeqRef.current;
    startMutation(async () => {
      try {
        const result = await approveAdminCmoReviewPostAction({
          input: { postId },
        });
        if (!result.ok) {
          toast.error(result.error.message || t("approveFailed"));
          return;
        }
        if (seq === loadSeqRef.current) {
          advanceCard("right", postId, projectId);
        }
      } catch {
        toast.error(t("approveFailed"));
      } finally {
        inFlightRef.current = false;
      }
    });
  }

  function openRewrite() {
    if (!current || inFlightRef.current || isMutating || slideDir !== null) {
      return;
    }
    setRewriteText(current.text);
    setMode("rewrite");
  }

  function handleSubmitRewrite() {
    if (!current || inFlightRef.current || isMutating || slideDir !== null) {
      return;
    }
    const trimmed = rewriteText.trim();
    if (!trimmed) {
      toast.error(t("rewriteEmptyError"));
      return;
    }
    inFlightRef.current = true;
    const postId = current.id;
    const projectId = current.projectId;
    const seq = loadSeqRef.current;
    startMutation(async () => {
      try {
        const result = await rewriteAdminCmoReviewPostAction({
          input: { postId, text: trimmed },
        });
        if (!result.ok) {
          toast.error(result.error.message || t("rewriteFailed"));
          return;
        }
        toast.success(t("rewriteSuccess"));
        if (seq === loadSeqRef.current) {
          advanceCard("right", postId, projectId);
        }
      } catch {
        toast.error(t("rewriteFailed"));
      } finally {
        inFlightRef.current = false;
      }
    });
  }

  function openRegenerate() {
    if (!current || inFlightRef.current || isMutating || slideDir !== null) {
      return;
    }
    setRegenNote("");
    setRegenTarget("both");
    setMode("regenerate");
  }

  function handleSubmitRegenerate() {
    if (!current || inFlightRef.current || isMutating || slideDir !== null) {
      return;
    }
    inFlightRef.current = true;
    const postId = current.id;
    const projectId = current.projectId;
    const note = regenNote.trim();
    const seq = loadSeqRef.current;
    startMutation(async () => {
      try {
        const result = await regenerateAdminCmoReviewPostAction({
          input: {
            postId,
            target: regenTarget,
            ...(note ? { note } : {}),
          },
        });
        if (!result.ok) {
          toast.error(result.error.message || t("regenerateFailed"));
          return;
        }
        toast.success(t("regenerateSuccess"));
        if (seq === loadSeqRef.current) {
          advanceCard("left", postId, projectId);
        }
      } catch {
        toast.error(t("regenerateFailed"));
      } finally {
        inFlightRef.current = false;
      }
    });
  }

  function handleSelectProject(projectId: string | null) {
    setSelectedProjectId(projectId);
    loadQueue(projectId, selectedProvider);
  }

  function handleSelectProvider(provider: ProviderKey | null) {
    setSelectedProvider(provider);
    loadQueue(selectedProjectId, provider);
  }

  function handleResetFilters() {
    setSelectedProjectId(null);
    setSelectedProvider(null);
    loadQueue(null, null);
  }

  useEventListener("window", "keydown", (event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229) {
      return;
    }
    if (!current || inFlightRef.current || isMutating || slideDir !== null) {
      return;
    }

    if (event.key === "Escape" && mode !== "review") {
      event.preventDefault();
      setMode("review");
      return;
    }

    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      if (mode === "rewrite") {
        event.preventDefault();
        handleSubmitRewrite();
      } else if (mode === "regenerate") {
        event.preventDefault();
        handleSubmitRegenerate();
      }
      return;
    }

    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable)
    ) {
      return;
    }

    if (mode !== "review") return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;

    if (event.key === "ArrowRight" || event.key === "a" || event.key === "A") {
      event.preventDefault();
      handleApprove();
    } else if (event.key === "e" || event.key === "E") {
      event.preventDefault();
      openRewrite();
    } else if (
      event.key === "ArrowLeft" ||
      event.key === "r" ||
      event.key === "R"
    ) {
      event.preventDefault();
      openRegenerate();
    }
  });

  return (
    <div className="space-y-6">
      {/* Top Bar */}
      <section className={HOLDER_CLASS}>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="relative shrink-0">
              <Image
                src="/images/alexa.jpg"
                alt={t("alexaAlt")}
                width={44}
                height={44}
                className="border-border size-11 rounded-full border object-cover"
              />
              <span
                aria-hidden="true"
                className="bg-primary text-primary-foreground border-card absolute -right-0.5 -bottom-0.5 flex size-4 items-center justify-center rounded-full border"
              >
                <Check className="size-2.5" strokeWidth={3} />
              </span>
            </div>
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-semibold tracking-tight">
                  {t("title")}
                </h1>
                <Badge variant="default">
                  {t("remainingCount", { count: remainingCount })}
                </Badge>
                {reviewedCount > 0 && (
                  <Badge variant="secondary">
                    {t("reviewedCount", { count: reviewedCount })}
                  </Badge>
                )}
              </div>
              <p className="text-muted-foreground text-sm">
                {t("description")}
              </p>
            </div>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            loading={isRefreshing}
            onClick={() => loadQueue(selectedProjectId, selectedProvider)}
          >
            <RefreshCw className="size-4" aria-hidden />
            {t("refresh")}
          </Button>
        </div>

        {/* Workspace & Channel filter pills */}
        {(projects.length > 0 || selectedProjectId || selectedProvider) && (
          <div className="mt-4 flex flex-col gap-3 border-t border-border pt-4">
            {(projects.length > 0 || selectedProjectId !== null) && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-muted-foreground mr-1 text-xs font-medium">
                  {t("filters.workspaces")}
                </span>
                <Button
                  type="button"
                  size="sm"
                  aria-pressed={selectedProjectId === null}
                  variant={selectedProjectId === null ? "secondary" : "outline"}
                  onClick={() => handleSelectProject(null)}
                >
                  {t("filters.allWorkspaces")}
                </Button>
                {projects.map((project) => (
                  <Button
                    key={project.projectId}
                    type="button"
                    size="sm"
                    aria-pressed={selectedProjectId === project.projectId}
                    variant={
                      selectedProjectId === project.projectId
                        ? "secondary"
                        : "outline"
                    }
                    onClick={() => handleSelectProject(project.projectId)}
                  >
                    <span>{project.businessName}</span>
                    <span className="text-xs opacity-75">
                      ({formatter.number(project.pendingCount)})
                    </span>
                  </Button>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-muted-foreground mr-1 text-xs font-medium">
                {t("filters.channels")}
              </span>
              <Button
                type="button"
                size="sm"
                aria-pressed={selectedProvider === null}
                variant={selectedProvider === null ? "secondary" : "outline"}
                onClick={() => handleSelectProvider(null)}
              >
                {t("filters.allChannels")}
              </Button>
              {PROVIDERS.map((provider) => (
                <Button
                  key={provider}
                  type="button"
                  size="sm"
                  aria-pressed={selectedProvider === provider}
                  variant={
                    selectedProvider === provider ? "secondary" : "outline"
                  }
                  onClick={() => handleSelectProvider(provider)}
                >
                  <SocialPostProviderIcon
                    provider={provider}
                    className="size-3.5"
                    aria-hidden
                  />
                  {t(`providers.${provider}`)}
                </Button>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Main Deck Stage */}
      <section className={cn(HOLDER_CLASS, "py-8")}>
        {current ? (
          <div className="mx-auto max-w-2xl space-y-6">
            {/* Stacked card deck */}
            <div className="relative pt-3">
              {items.length > 2 && (
                <div
                  aria-hidden="true"
                  className={cn(
                    HOLDER_ITEM_CLASS,
                    "bg-muted pointer-events-none absolute inset-x-6 top-0 bottom-4 rounded-xl",
                  )}
                />
              )}
              {items.length > 1 && (
                <div
                  aria-hidden="true"
                  className={cn(
                    HOLDER_ITEM_CLASS,
                    "bg-secondary pointer-events-none absolute inset-x-3 top-1.5 bottom-2 rounded-xl",
                  )}
                />
              )}

              {/* Active hero card */}
              <article
                data-testid="cmo-review-card"
                className={cn(
                  HOLDER_ITEM_CLASS,
                  "bg-card relative z-10 overflow-hidden rounded-xl shadow-sm transition-[transform,opacity] duration-200 motion-reduce:transition-none motion-reduce:transform-none",
                  slideDir === "right" && "translate-x-16 rotate-2 opacity-0",
                  slideDir === "left" && "-translate-x-16 -rotate-2 opacity-0",
                )}
              >
                {/* Card Header */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="bg-muted border-border flex size-9 shrink-0 items-center justify-center rounded-lg border">
                      {isKnownProvider(current.provider) ? (
                        <SocialPostProviderIcon
                          provider={current.provider}
                          className="size-4"
                          aria-hidden
                        />
                      ) : (
                        <Calendar className="size-4" aria-hidden />
                      )}
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-semibold">
                          {current.businessName}
                        </span>
                        <Badge variant="secondary" className="text-2xs">
                          {current.format}
                        </Badge>
                        {current.pillar && (
                          <Badge variant="outline" className="text-2xs">
                            {current.pillar}
                          </Badge>
                        )}
                      </div>
                      <div className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-2 text-xs">
                        <span>
                          {isKnownProvider(current.provider)
                            ? t(`providers.${current.provider}`)
                            : current.provider}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {current.scheduledAt
                            ? formatter.dateTime(
                                new Date(current.scheduledAt),
                                "dateTime",
                              )
                            : t("unscheduled")}
                        </span>
                      </div>
                    </div>
                  </div>

                  <Badge variant="outline" className="text-2xs">
                    {current.status}
                  </Badge>
                </div>

                {/* Card Body */}
                <div className="space-y-4 p-5">
                  {current.title && (
                    <h2 className="text-base font-semibold tracking-tight">
                      {current.title}
                    </h2>
                  )}

                  {current.reviewFindings && (
                    <div className="border-border rounded-lg border p-3 text-sm">
                      <p className="font-medium">{t("heldFindings")}</p>
                      <ul className="text-muted-foreground mt-1 list-disc space-y-1 pl-5">
                        {current.reviewFindings.map((finding) => (
                          <li key={finding}>{finding}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Media preview */}
                  {current.media.length > 0 && (
                    <div
                      className={cn(
                        "grid gap-2",
                        current.media.length > 1
                          ? "grid-cols-2"
                          : "grid-cols-1",
                      )}
                    >
                      {current.media.map((item, idx) =>
                        item.kind === "video" ? (
                          <div
                            key={`${item.url}-${idx}`}
                            className="bg-muted border-border overflow-hidden rounded-lg border"
                          >
                            <video
                              src={item.url}
                              controls
                              playsInline
                              className="max-h-96 w-full object-contain"
                            />
                          </div>
                        ) : (
                          <div
                            key={`${item.url}-${idx}`}
                            className="bg-muted border-border overflow-hidden rounded-lg border"
                          >
                            {/* External user-generated media URLs come from Blob/CDN hosts */}
                            <img
                              src={item.url}
                              alt={t("mediaAlt", { index: idx + 1 })}
                              className="max-h-96 w-full object-contain"
                            />
                          </div>
                        ),
                      )}
                    </div>
                  )}

                  {/* Copy view or inline Rewrite textarea */}
                  {mode === "rewrite" ? (
                    <div className="space-y-3">
                      <Textarea
                        aria-label={t("rewriteLabel")}
                        value={rewriteText}
                        onChange={(event) => setRewriteText(event.target.value)}
                        rows={7}
                        className="text-sm leading-relaxed"
                        autoFocus
                      />
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-muted-foreground text-xs tabular-nums">
                          {current.textLimit === null
                            ? null
                            : t("textLimit", {
                                limit: formatter.number(current.textLimit),
                              })}
                        </span>
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setMode("review")}
                            disabled={isMutating}
                          >
                            <X className="size-4" aria-hidden />
                            {t("cancel")}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            loading={isMutating}
                            onClick={handleSubmitRewrite}
                          >
                            <Check className="size-4" aria-hidden />
                            {t("saveAndApprove")}
                            <kbd className="bg-secondary text-secondary-foreground ml-1 rounded px-1.5 py-0.5 text-2xs font-medium">
                              ⌘↵
                            </kbd>
                          </Button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <div className="bg-muted rounded-lg p-4 text-sm leading-relaxed whitespace-pre-wrap">
                        {current.text}
                      </div>
                      <p className="text-muted-foreground text-xs tabular-nums">
                        {current.textLimit === null
                          ? t("charCount", {
                              count: formatter.number(current.textLength),
                            })
                          : t("textCount", {
                              count: formatter.number(current.textLength),
                              limit: formatter.number(current.textLimit),
                            })}
                      </p>
                    </div>
                  )}

                  {/* Inline Regenerate quick panel */}
                  {mode === "regenerate" && (
                    <div className="bg-muted border-border space-y-3 rounded-lg border p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-semibold">
                          {t("regeneratePrompt")}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {(["copy", "visual", "both"] as const).map(
                            (targetOption) => (
                              <Button
                                key={targetOption}
                                type="button"
                                size="sm"
                                aria-pressed={regenTarget === targetOption}
                                variant={
                                  regenTarget === targetOption
                                    ? "secondary"
                                    : "outline"
                                }
                                onClick={() => setRegenTarget(targetOption)}
                              >
                                {t(`targets.${targetOption}`)}
                              </Button>
                            ),
                          )}
                        </div>
                      </div>

                      <Input
                        value={regenNote}
                        onChange={(event) => setRegenNote(event.target.value)}
                        placeholder={t("regenerateNotePlaceholder")}
                        aria-label={t("regenerateNotePlaceholder")}
                        maxLength={400}
                        autoFocus
                      />

                      <div className="flex items-center justify-end gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setMode("review")}
                          disabled={isMutating}
                        >
                          {t("cancel")}
                        </Button>
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          loading={isMutating}
                          onClick={handleSubmitRegenerate}
                        >
                          <RotateCcw className="size-4" aria-hidden />
                          {t("confirmRegenerate")}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>

                {/* 3 unmistakable actions */}
                <div className="bg-muted flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-4">
                  <Button
                    type="button"
                    variant="outline"
                    size="lg"
                    disabled={isMutating || slideDir !== null}
                    onClick={openRegenerate}
                    className="flex-1"
                  >
                    <ArrowLeft className="size-4" aria-hidden />
                    <span>{t("actions.regenerate")}</span>
                    <kbd className="bg-card border-border text-muted-foreground ml-1 rounded border px-1.5 py-0.5 text-2xs font-medium">
                      R
                    </kbd>
                  </Button>

                  <Button
                    type="button"
                    variant="outline"
                    size="lg"
                    disabled={isMutating || slideDir !== null}
                    onClick={openRewrite}
                    className="flex-1"
                  >
                    <PenLine className="size-4" aria-hidden />
                    <span>{t("actions.rewrite")}</span>
                    <kbd className="bg-card border-border text-muted-foreground ml-1 rounded border px-1.5 py-0.5 text-2xs font-medium">
                      E
                    </kbd>
                  </Button>

                  <Button
                    type="button"
                    variant="default"
                    size="lg"
                    loading={isMutating && mode === "review"}
                    disabled={slideDir !== null || mode !== "review"}
                    onClick={handleApprove}
                    className="flex-1"
                  >
                    <Check className="size-4" aria-hidden />
                    <span>{t("actions.approve")}</span>
                    <ArrowRight className="size-4" aria-hidden />
                    <kbd className="bg-card text-foreground ml-1 rounded px-1.5 py-0.5 text-2xs font-medium">
                      A
                    </kbd>
                  </Button>
                </div>
              </article>
            </div>

            <p className="text-muted-foreground text-center text-xs">
              {t("shortcutsHint")}
            </p>
          </div>
        ) : (
          <div className="mx-auto flex max-w-md flex-col items-center space-y-4 py-12 text-center">
            <div className="relative">
              <Image
                src="/images/alexa.jpg"
                alt={t("alexaAlt")}
                width={72}
                height={72}
                className="border-border size-18 rounded-full border-2 object-cover"
              />
              <span
                aria-hidden="true"
                className="bg-primary text-primary-foreground border-card absolute right-0 bottom-0 flex size-6 items-center justify-center rounded-full border-2"
              >
                <Check className="size-3.5" strokeWidth={3} />
              </span>
            </div>
            <div className="space-y-1">
              <h2 className="text-lg font-semibold tracking-tight">
                {t("emptyTitle")}
              </h2>
              <p className="text-muted-foreground text-sm">
                {t("emptyDescription")}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {selectedProjectId || selectedProvider ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={isRefreshing}
                  onClick={handleResetFilters}
                >
                  {t("filters.resetFilters")}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                loading={isRefreshing}
                onClick={() => loadQueue(selectedProjectId, selectedProvider)}
              >
                <RefreshCw className="size-4" aria-hidden />
                {t("checkAgain")}
              </Button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
