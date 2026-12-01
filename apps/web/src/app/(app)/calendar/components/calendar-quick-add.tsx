"use client";

import type { CalendarPerson } from "@sokosumi/core-client";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { layerStyle } from "@/app/calendar/calendar-model";
import {
  parseQuickAdd,
  type QuickAddInput,
  type QuickAddParse,
} from "@/app/calendar/quick-add-parser";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { UserProfileAvatar } from "@/components/user/user-profile-avatar";
import { cn } from "@/lib/utils";

const EXAMPLES = [
  "Competitor report every Monday 9:00",
  "Post LinkedIn teaser Thu 14:00",
  "Call with Jana Tue 10:00",
  "Follow up with Jana at Brand Lab on Friday",
  "Albina off Dec 21–23",
];

const WEEKDAY_NAMES = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const;

export interface QuickAddProps {
  open: boolean;
  onClose: () => void;
  prefill: string;
  input: QuickAddInput;
  people: readonly CalendarPerson[];
  /** The provider name of the viewer's first connected calendar, if any. */
  calendarName: string | null;
  onCommit: (parse: QuickAddParse) => Promise<boolean>;
}

/** One sentence in, a live "Creates / Title / When / For" preview, Enter writes it where it belongs. */
export function CalendarQuickAdd({
  open,
  onClose,
  prefill,
  input,
  people,
  calendarName,
  onCommit,
}: QuickAddProps) {
  const t = useTranslations("App.Calendar");
  const format = useFormatter();
  const [text, setText] = useState(prefill);
  const [busy, setBusy] = useState(false);
  const parse = parseQuickAdd(text, input);
  const person = parse?.personId
    ? people.find((item) => item.id === parse.personId)
    : undefined;
  const kindKey = parse
    ? parse.kind === "tasks" && !parse.repeat
      ? "taskOnce"
      : parse.kind
    : null;
  const destination = kindKey
    ? kindKey === "meetings"
      ? (calendarName ?? t("quickAdd.dest.noCalendar"))
      : t(`quickAdd.dest.${kindKey}`)
    : "";

  async function submit() {
    if (!parse || busy) return;
    setBusy(true);
    const done = await onCommit(parse).finally(() => setBusy(false));
    if (done) {
      setText("");
      onClose();
    }
  }

  return (
    <Dialog onOpenChange={(next) => (next ? undefined : onClose())} open={open}>
      <DialogContent
        className="top-20 translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl"
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">{t("quickAdd.label")}</DialogTitle>
        <input
          aria-label={t("quickAdd.label")}
          autoComplete="off"
          className="text-foreground placeholder:text-muted-foreground w-full bg-transparent px-4 py-3.5 text-base font-medium outline-none"
          data-testid="calendar-quick-add"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void submit();
            }
          }}
          placeholder={t("quickAdd.placeholder")}
          value={text}
        />
        <div
          className="border-border grid gap-2 border-t px-4 py-3 text-xs"
          data-testid="calendar-quick-add-preview"
        >
          {!parse ? (
            <p className="text-muted-foreground">{t("quickAdd.hint")}</p>
          ) : (
            <>
              <div className="grid grid-cols-[80px_1fr] gap-2.5">
                <span className="text-muted-foreground">
                  {t("quickAdd.creates")}
                </span>
                <span
                  className="flex items-center gap-1.5"
                  style={layerStyle(parse.kind)}
                >
                  <i
                    aria-hidden
                    className="calendar-swatch inline-block size-2 rounded-xs"
                  />
                  <span className="text-foreground">
                    {t(`quickAdd.kind.${kindKey ?? parse.kind}`)}
                  </span>
                  <span className="text-muted-foreground">· {destination}</span>
                </span>
              </div>
              <div className="grid grid-cols-[80px_1fr] gap-2.5">
                <span className="text-muted-foreground">
                  {t("quickAdd.title")}
                </span>
                <span>{parse.title}</span>
              </div>
              <div className="grid grid-cols-[80px_1fr] gap-2.5">
                <span className="text-muted-foreground">
                  {t("quickAdd.when")}
                </span>
                <span>
                  {format.dateTime(new Date(`${parse.date}T12:00:00Z`), {
                    weekday: "short",
                    month: "short",
                    day: "numeric",
                    timeZone: "UTC",
                  })}
                  {parse.to
                    ? ` – ${format.dateTime(new Date(`${parse.to}T12:00:00Z`), { month: "short", day: "numeric", timeZone: "UTC" })}`
                    : ""}
                  {parse.time
                    ? ` · ${String(parse.time.hour).padStart(2, "0")}:${String(parse.time.minute).padStart(2, "0")}`
                    : parse.allDay
                      ? ` · ${t("week.allDay")}`
                      : " · 09:00"}
                  {parse.repeat
                    ? ` · ${
                        parse.repeat === "daily"
                          ? t("quickAdd.daily")
                          : t("quickAdd.repeats", {
                              day: t(
                                `weekday.${WEEKDAY_NAMES[parse.repeat.weekday]}`,
                              ),
                            })
                      }`
                    : ""}
                </span>
              </div>
              {person ? (
                <div className="grid grid-cols-[80px_1fr] gap-2.5">
                  <span className="text-muted-foreground">
                    {parse.kind === "leave"
                      ? t("quickAdd.person")
                      : t("quickAdd.for")}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <UserProfileAvatar
                      image={person.image ?? undefined}
                      name={person.name}
                    />
                    {person.name}
                  </span>
                </div>
              ) : null}
            </>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5 px-4 pb-3">
          {EXAMPLES.map((example) => (
            <button
              className={cn(
                "bg-muted text-muted-foreground hover:text-foreground rounded-full px-2.5 py-0.5 text-2xs",
              )}
              key={example}
              onClick={() => setText(example)}
              type="button"
            >
              {example}
            </button>
          ))}
        </div>
        <div className="border-border text-muted-foreground flex items-center justify-between gap-3 border-t px-4 py-2.5 text-2xs">
          <span>{t("quickAdd.foot")}</span>
          <span className="truncate">{t("quickAdd.lands")}</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
