"use client";

import { Check } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { layerStyle } from "@/app/calendar/calendar-model";
import {
  type ListEvent,
  MAX_LIST_LINES,
  parseEventList,
} from "@/app/calendar/event-list";
import type { QuickAddInput } from "@/app/calendar/quick-add-parser";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

type Outcome = "added" | "failed";

export interface CalendarListFormProps {
  /** The pasted text it opens with. */
  initialText: string;
  input: QuickAddInput;
  /** Makes one own event; true when it was made. */
  onAdd: (event: ListEvent) => Promise<boolean>;
  /** Every readable line is in: close and show the first day. */
  onDone: (firstDate: string) => void;
  onBack: () => void;
  className?: string;
}

/** A line's identity across edits: the same line twice is two events. */
function keysOf(lines: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return lines.map((line) => {
    const n = (seen.get(line) ?? 0) + 1;
    seen.set(line, n);
    return `${n}:${line}`;
  });
}

/**
 * A pasted list, one own event per line. Each line shows what it became
 * before anything is made. A line once added stays added, so pressing the
 * button again sends only the lines that failed or are new.
 */
export function CalendarListForm({
  initialText,
  input,
  onAdd,
  onDone,
  onBack,
  className,
}: CalendarListFormProps) {
  const t = useTranslations("App.Calendar.list");
  const format = useFormatter();
  const [text, setText] = useState(initialText);
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  const [busy, setBusy] = useState(false);

  const rows = parseEventList(text, input);
  const keys = keysOf(rows.map((row) => row.line));
  const todo = rows.flatMap((row, index) =>
    row.event && outcomes[keys[index]!] !== "added"
      ? [{ key: keys[index]!, event: row.event }]
      : [],
  );
  const failed = todo.filter(({ key }) => outcomes[key] === "failed").length;
  const unread = rows.filter((row) => !row.event).length;
  const longList = text.split(/\r?\n/).filter((line) => line.trim()).length;

  const day = (date: string) =>
    format.dateTime(new Date(`${date}T12:00:00Z`), {
      weekday: "short",
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    });
  function when(event: ListEvent): string {
    const from = day(event.date);
    if (event.to) return `${from} – ${day(event.to)}`;
    if (!event.time) return `${from} · ${t("allDay")}`;
    const clock = `${String(event.time.hour).padStart(2, "0")}:${String(event.time.minute).padStart(2, "0")}`;
    return `${from} · ${format.dateTime(new Date(`${event.date}T${clock}:00Z`), "time", { timeZone: "UTC" })}`;
  }

  async function addAll() {
    if (busy || todo.length === 0) return;
    setBusy(true);
    const next = { ...outcomes };
    for (const { key, event } of todo) {
      next[key] = (await onAdd(event).catch(() => false)) ? "added" : "failed";
      setOutcomes({ ...next });
    }
    setBusy(false);
    const first = todo.find(({ key }) => next[key] === "added");
    if (first && todo.every(({ key }) => next[key] === "added"))
      onDone(first.event.date);
  }

  return (
    <aside
      aria-label={t("title")}
      className={cn("bg-background flex flex-col overflow-y-auto", className)}
      data-testid="calendar-list-form"
      style={layerStyle("meetings")}
    >
      <form
        className="grid gap-3 p-4 text-xs"
        onSubmit={(event) => {
          event.preventDefault();
          void addAll();
        }}
      >
        <div className="grid gap-1">
          <h2 className="text-base font-semibold">{t("title")}</h2>
          <p className="text-muted-foreground leading-4">{t("hint")}</p>
        </div>
        <Textarea
          aria-label={t("lines")}
          autoFocus
          className="min-h-24 text-sm"
          data-testid="calendar-list-text"
          onChange={(event) => setText(event.target.value)}
          placeholder={t("placeholder")}
          value={text}
        />
        {rows.length > 0 ? (
          <ul className="grid gap-1" data-testid="calendar-list-rows">
            {rows.map((row, index) => {
              const outcome = outcomes[keys[index]!];
              return (
                <li
                  className="border-border flex items-start gap-2 rounded-lg border px-2.5 py-2"
                  data-outcome={outcome ?? (row.event ? "ready" : "unread")}
                  key={keys[index]}
                >
                  {row.event ? (
                    <i
                      aria-hidden
                      className="calendar-swatch mt-1 inline-block size-2 shrink-0 rounded-xs"
                    />
                  ) : null}
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <span className="truncate text-sm">
                      {row.event?.title ?? row.line}
                    </span>
                    <span
                      className={cn(
                        "text-muted-foreground",
                        (!row.event || outcome === "failed") &&
                          "text-destructive",
                      )}
                    >
                      {row.event
                        ? outcome === "failed"
                          ? `${when(row.event)} · ${t("notAdded")}`
                          : when(row.event)
                        : t("noDate")}
                    </span>
                  </span>
                  {outcome === "added" ? (
                    <span className="text-muted-foreground flex shrink-0 items-center gap-1">
                      <Check aria-hidden className="size-3.5" />
                      {t("added")}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        <p className="text-muted-foreground leading-4" role="status">
          {[
            failed > 0 ? t("failedSummary", { count: failed }) : null,
            unread > 0 ? t("unreadSummary", { count: unread }) : null,
            longList > MAX_LIST_LINES
              ? t("tooMany", { max: MAX_LIST_LINES })
              : null,
          ]
            .filter(Boolean)
            .join(" ")}
        </p>
        <div className="flex justify-end gap-2 pt-1">
          <Button onClick={onBack} size="sm" type="button" variant="ghost">
            {t("back")}
          </Button>
          <Button
            data-testid="calendar-list-add"
            disabled={todo.length === 0}
            loading={busy}
            size="sm"
            type="submit"
            variant="default"
          >
            {failed > 0 && failed === todo.length
              ? t("retry", { count: failed })
              : t("add", { count: todo.length })}
          </Button>
        </div>
      </form>
    </aside>
  );
}
