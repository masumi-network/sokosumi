"use client";

import type { CmoChatWorkItem, CmoChatWorkTable } from "@sokosumi/core-client";
import {
  AlertCircle,
  Check,
  Circle,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Search,
  Table2,
  Users,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState, useTransition } from "react";

import { cmoProjectUrl } from "@/components/cmo-project-banner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { copyTextWithToast } from "@/hooks/use-clipboard";
import { cn } from "@/lib/utils";
import {
  loadCmoChatWorkTable,
  loadCmoChatWorkText,
  useCmoRoomContext,
} from "./cmo-room-context";

type SeoSuggestion = NonNullable<CmoChatWorkItem["suggestions"]>[number];

const SNIPPET_LIMITS = { title: 60, description: 155 } as const;

function truncateSnippet(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
}

function pagePathLabel(pageUrl: string | null | undefined): string {
  if (!pageUrl) return "/";
  try {
    const parsed = new URL(pageUrl);
    return `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
  } catch {
    return pageUrl;
  }
}

function readTurnIdFromMetadata(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object") return null;
  const bot = (metadata as { soko_bot?: unknown }).soko_bot;
  if (!bot || typeof bot !== "object") return null;
  const turnId = (bot as { turn_id?: unknown }).turn_id;
  return typeof turnId === "string" && turnId.length > 0 ? turnId : null;
}

/**
 * Renders CMO-specific chat work cards (tables, contacts, SEO before/after diffs,
 * SEO checks, background run plans, coworker Q&A) for a Cuso message's turn.
 */
export function CmoTurnWorkCards({ metadata }: { metadata: unknown }) {
  const cmoRoom = useCmoRoomContext();
  if (!cmoRoom) return null;
  const turnId = readTurnIdFromMetadata(metadata);
  if (!turnId) return null;
  const items = cmoRoom.inlineWorkByTurnId.get(turnId);
  if (!items || items.length === 0) return null;

  return (
    <div
      className="my-2 flex min-w-0 flex-col gap-2"
      data-testid="cmo-chat-work-cards"
    >
      {items.map((item) => (
        <CmoChatWorkCard
          key={item.id}
          work={item}
          projectId={cmoRoom.projectId}
          loadText={(id) => loadCmoChatWorkText(cmoRoom.projectId, id)}
          loadTable={(id) => loadCmoChatWorkTable(cmoRoom.projectId, id)}
        />
      ))}
    </div>
  );
}

export interface CmoChatWorkCardProps {
  work: CmoChatWorkItem;
  projectId: string;
  loadText: (id: string) => Promise<string | null>;
  loadTable: (id: string) => Promise<CmoChatWorkTable["table"] | null>;
}

export function CmoChatWorkCard({
  work,
  projectId,
  loadText,
  loadTable,
}: CmoChatWorkCardProps) {
  if (work.kind === "table" && work.table) {
    return (
      <CmoWorkTableCard work={work} table={work.table} loadTable={loadTable} />
    );
  }
  if (work.kind === "contacts") {
    return <CmoWorkContactsCard work={work} />;
  }
  if (work.kind === "seo_saved") {
    return <CmoWorkSeoCard work={work} projectId={projectId} />;
  }
  return <CmoWorkWordsCard work={work} loadText={loadText} />;
}

function CmoWorkTableCard({
  work,
  table,
  loadTable,
}: {
  work: CmoChatWorkItem;
  table: NonNullable<CmoChatWorkItem["table"]>;
  loadTable: CmoChatWorkCardProps["loadTable"];
}) {
  const t = useTranslations("Components.ChatResults.cmoWork");
  const format = useFormatter();
  const [all, setAll] = useState<CmoChatWorkTable["table"] | null>(null);
  const [missing, setMissing] = useState(false);
  const [loading, startLoading] = useTransition();
  const shown = all ?? table;
  const hidden = shown.total - shown.rows.length;

  return (
    <article
      data-testid="cmo-work-table-card"
      className="bg-background w-full min-w-0 max-w-2xl rounded-xl border"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Table2
            aria-hidden
            className="text-muted-foreground size-4 shrink-0"
          />
          <span className="text-foreground truncate text-xs font-semibold">
            {work.title}
          </span>
        </div>
        <span className="text-muted-foreground text-xs tabular-nums">
          {shown.total === 0
            ? t("tableEmpty")
            : hidden > 0
              ? t("tablePartial", {
                  shown: format.number(shown.rows.length),
                  total: format.number(shown.total),
                })
              : t("tableTotal", { count: shown.total })}
        </span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="bg-card-background border-b">
              {shown.columns.map((column, index) => (
                <th
                  key={`${column}-${index}`}
                  scope="col"
                  className="text-muted-foreground px-3 py-2 font-medium whitespace-nowrap"
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {shown.rows.map((row, rowIndex) => (
              <tr key={rowIndex} className="hover:bg-accent transition-colors">
                {shown.columns.map((_, colIndex) => (
                  <td
                    key={colIndex}
                    className="text-foreground px-3 py-2 align-top wrap-break-word"
                  >
                    {row[colIndex] ?? ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {missing || (all === null && work.readable) || all !== null ? (
        <div className="flex flex-wrap items-center gap-2 border-t px-4 py-2">
          {missing ? (
            <p className="text-muted-foreground text-xs" role="alert">
              {t("loadFailed")}
            </p>
          ) : null}
          {all === null && work.readable ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={loading}
              onClick={() =>
                startLoading(async () => {
                  const full = await loadTable(work.id).catch(() => null);
                  setAll(full);
                  setMissing(full === null);
                })
              }
            >
              {t("showAll")}
            </Button>
          ) : null}
          {all !== null ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setAll(null)}
            >
              {t("showLess")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function CmoWorkContactsCard({ work }: { work: CmoChatWorkItem }) {
  const t = useTranslations("Components.ChatResults.cmoWork");
  const format = useFormatter();
  const total = work.total ?? work.people.length;
  const more = Math.max(0, total - work.people.length);

  return (
    <article
      data-testid="cmo-work-contacts-card"
      className="bg-background w-full min-w-0 max-w-xl rounded-xl border"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Users
            aria-hidden
            className="text-muted-foreground size-4 shrink-0"
          />
          <span className="text-foreground truncate text-xs font-semibold">
            {work.title}
          </span>
        </div>
        <Badge variant="muted" className="tabular-nums">
          {format.number(total)}
        </Badge>
      </div>

      <div className="p-4">
        {work.people.length > 0 ? (
          <ul className="divide-y">
            {work.people.map((person, index) => (
              <li
                key={`${person.name}-${index}`}
                className="flex flex-wrap items-baseline justify-between gap-2 py-2 first:pt-0 last:pb-0 text-sm"
              >
                <span className="text-foreground font-medium">
                  {person.name}
                </span>
                {person.detail ? (
                  <span className="text-muted-foreground text-xs">
                    {person.detail}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-xs">{t("contactsEmpty")}</p>
        )}
        {more > 0 ? (
          <p className="text-muted-foreground mt-2 text-xs">
            {t("andMore", { count: format.number(more) })}
          </p>
        ) : null}
      </div>
    </article>
  );
}

function CmoWorkSeoCard({
  work,
  projectId,
}: {
  work: CmoChatWorkItem;
  projectId: string;
}) {
  const t = useTranslations("Components.ChatResults.cmoWork");
  const suggestions = work.suggestions ?? [];
  const seoHref = cmoProjectUrl(projectId, "seo");

  return (
    <article
      data-testid="cmo-work-seo-card"
      className="bg-background w-full min-w-0 max-w-2xl rounded-xl border"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Search
            aria-hidden
            className="text-muted-foreground size-4 shrink-0"
          />
          <span className="text-foreground truncate text-xs font-semibold">
            {work.title}
          </span>
        </div>
        <Badge variant="muted" className="tabular-nums">
          {suggestions.length}
        </Badge>
      </div>

      <ul className="divide-y px-4">
        {suggestions.map((item) => (
          <li key={item.id} className="space-y-2.5 py-3">
            <p className="text-foreground text-sm font-medium wrap-break-word">
              {item.title}
            </p>
            {item.kind === "page_change" && item.newText && item.currentText ? (
              <SeoBeforeAfter change={item} newText={item.newText} />
            ) : item.kind === "page_change" && item.newText ? (
              <p className="text-foreground text-sm wrap-break-word">
                {item.newText}
              </p>
            ) : (
              <p className="text-muted-foreground text-xs wrap-break-word">
                {item.keyword
                  ? `${t("seoKeyword", { keyword: item.keyword })} `
                  : ""}
                {item.hasDraft ? t("seoWrittenReady") : item.why}
              </p>
            )}
          </li>
        ))}
      </ul>

      <div className="flex items-center justify-end border-t px-4 py-2.5 text-xs">
        <a
          href={seoHref}
          target="_blank"
          rel="noopener noreferrer"
          className="text-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-sm font-medium outline-none hover:underline focus-visible:ring-2"
        >
          {t("openSeoInCmo")}
          <ExternalLink aria-hidden className="size-3.5" />
        </a>
      </div>
    </article>
  );
}

function SeoBeforeAfter({
  change,
  newText,
}: {
  change: SeoSuggestion;
  newText: string;
}) {
  const t = useTranslations("Components.ChatResults.cmoWork");
  const isSnippet =
    change.element === "title" || change.element === "description";
  const path = pagePathLabel(change.pageUrl);

  function renderSide(label: string, text: string, isAfter: boolean) {
    return (
      <div
        className={cn(
          "space-y-1.5 rounded-lg border p-3",
          isAfter ? "bg-background" : "bg-card-background",
        )}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground text-xs font-medium">
            {label}
          </span>
          {isAfter ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() =>
                void copyTextWithToast(text, {
                  copySuccessMessage: t("copied"),
                  copyErrorMessage: t("copyFailed"),
                })
              }
            >
              <Copy aria-hidden className="size-3.5" />
              {t("copy")}
            </Button>
          ) : null}
        </div>
        {isSnippet ? (
          <div className="space-y-0.5">
            <p className="text-muted-foreground truncate text-xs">{path}</p>
            {change.element === "title" ? (
              <p className="text-foreground text-sm font-semibold wrap-break-word">
                {truncateSnippet(text, SNIPPET_LIMITS.title)}
              </p>
            ) : (
              <p className="text-muted-foreground text-xs wrap-break-word">
                {truncateSnippet(text, SNIPPET_LIMITS.description)}
              </p>
            )}
          </div>
        ) : (
          <p className="text-foreground text-sm wrap-break-word">{text}</p>
        )}
      </div>
    );
  }

  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {renderSide(t("seoNow"), change.currentText ?? "", false)}
      {renderSide(t("seoAfter"), newText, true)}
    </div>
  );
}

function CmoWorkWordsCard({
  work,
  loadText,
}: {
  work: CmoChatWorkItem;
  loadText: CmoChatWorkCardProps["loadText"];
}) {
  const t = useTranslations("Components.ChatResults.cmoWork");
  const [words, setWords] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [loading, startLoading] = useTransition();

  const who = work.by ?? t("defaultHelper");
  const statusText =
    work.kind === "run"
      ? work.state === "ready"
        ? t("runReady")
        : work.state === "stopped"
          ? t("runStopped")
          : work.state === "failed"
            ? t("runFailed")
            : t("runMaking")
      : work.kind === "question"
        ? work.state === "ready"
          ? t("questionAnswered", { who })
          : t("questionAsked", { who })
        : work.state === "making"
          ? t("helperWorking", { who })
          : work.state === "waiting"
            ? t("helperWaiting", { who })
            : work.state === "ready"
              ? t("helperDone", { who })
              : t("helperFailed", { who });

  return (
    <article
      data-testid="cmo-work-words-card"
      className="bg-background w-full min-w-0 max-w-xl space-y-3 rounded-xl border p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        {work.state === "ready" ? (
          <span
            aria-hidden
            className="bg-semantic-success text-semantic-success-foreground inline-flex size-4 shrink-0 items-center justify-center rounded-full"
          >
            <Check className="size-2.5" />
          </span>
        ) : work.state === "failed" ? (
          <AlertCircle
            aria-hidden
            className="text-muted-foreground size-4 shrink-0"
          />
        ) : (
          <span
            aria-hidden
            className="bg-primary size-2 shrink-0 rounded-full"
          />
        )}
        <span
          className="text-muted-foreground text-xs font-medium"
          role={work.state === "making" ? "status" : undefined}
        >
          {statusText}
        </span>
      </div>

      <p className="text-foreground text-sm font-medium wrap-break-word">
        {work.title}
      </p>

      {work.steps.length > 0 ? (
        <ul className="space-y-1.5">
          {work.steps.map((step, index) => (
            <li
              key={`${step.label}-${index}`}
              className="flex items-start gap-2 text-xs"
            >
              {step.state === "done" ? (
                <span
                  aria-hidden
                  className="bg-semantic-success text-semantic-success-foreground mt-0.5 inline-flex size-3.5 shrink-0 items-center justify-center rounded-full"
                >
                  <Check className="size-2.5" />
                </span>
              ) : step.state === "now" ? (
                <span
                  aria-hidden
                  className="bg-primary mt-1 size-2 shrink-0 rounded-full"
                />
              ) : (
                <Circle
                  aria-hidden
                  className="text-muted-foreground mt-0.5 size-3.5 shrink-0"
                />
              )}
              <span
                className={cn(
                  "min-w-0 wrap-break-word",
                  step.state === "next"
                    ? "text-muted-foreground"
                    : "text-foreground",
                )}
              >
                {step.label}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {work.state === "making" ? (
        <p className="text-muted-foreground text-xs">
          {work.kind === "question"
            ? t("waitingQuestion")
            : work.kind === "audit"
              ? t("waitingAudit")
              : t("waitingDefault")}
        </p>
      ) : null}

      {work.text && words === null ? (
        <p className="text-muted-foreground text-sm whitespace-pre-wrap wrap-break-word">
          {work.text}
        </p>
      ) : null}

      {words !== null ? (
        <div className="bg-card-background max-h-96 overflow-y-auto rounded-lg p-3 text-sm whitespace-pre-wrap wrap-break-word">
          {words}
        </div>
      ) : null}

      {missing ? (
        <p className="text-muted-foreground text-xs" role="alert">
          {t("loadFailed")}
        </p>
      ) : null}

      {work.files.length > 0 ? (
        <ul className="flex flex-wrap gap-2">
          {work.files.map((file) => (
            <li key={file.url}>
              <a
                href={file.url}
                target="_blank"
                rel="noopener noreferrer"
                download
                className="bg-muted hover:bg-card-background-hover focus-visible:ring-ring inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs outline-none focus-visible:ring-2"
              >
                <FileText aria-hidden className="size-3.5 shrink-0" />
                <span>{file.name}</span>
                <Download aria-hidden className="size-3 shrink-0" />
              </a>
            </li>
          ))}
        </ul>
      ) : null}

      {(work.readable && words === null) || words !== null ? (
        <div className="flex items-center gap-2 pt-1">
          {work.readable && words === null ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={loading}
              onClick={() =>
                startLoading(async () => {
                  const text = await loadText(work.id).catch(() => null);
                  setWords(text);
                  setMissing(text === null);
                })
              }
            >
              {t("readIt")}
            </Button>
          ) : null}
          {words !== null ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setWords(null)}
            >
              {t("close")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
