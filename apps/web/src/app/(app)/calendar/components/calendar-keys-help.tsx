"use client";

import { useTranslations } from "next-intl";
import { Kbd } from "@/components/ui/kbd";

const KEYS: [string, string[]][] = [
  ["today", ["."]],
  ["prevNext", ["J", "K"]],
  ["views", ["D", "W", "M", "T", "A"]],
  ["new", ["C"]],
  ["search", ["/"]],
  ["rail", ["["]],
  ["close", ["Esc"]],
  ["help", ["?"]],
];

/** The keyboard map, in a corner, toggled with `?`. */
export function CalendarKeysHelp() {
  const t = useTranslations("App.Calendar.keys");
  return (
    <div
      className="bg-background border-border absolute end-3.5 bottom-3.5 z-20 w-72 rounded-xl border p-3.5 text-xs shadow-sm max-md:hidden"
      data-testid="calendar-keys"
      role="dialog"
      aria-label={t("title")}
    >
      <h4 className="mb-2 text-xs font-semibold">{t("title")}</h4>
      <dl className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1">
        {KEYS.map(([key, keys]) => (
          <div className="contents" key={key}>
            <dt>{t(key)}</dt>
            <dd className="flex gap-1">
              {keys.map((label) => (
                <Kbd
                  className="border-border bg-muted rounded border px-1 py-0.5 text-muted-foreground tracking-normal"
                  key={label}
                >
                  {label}
                </Kbd>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
