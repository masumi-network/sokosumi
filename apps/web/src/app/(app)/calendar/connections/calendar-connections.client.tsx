"use client";

import {
  type CalendarConnection,
  patchWorkspacesCalendarConnectionsById,
} from "@sokosumi/core-client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { layerStyle } from "@/app/calendar/calendar-model";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { getBrowserCoreClient } from "@/lib/clients/core.browser.client";
import { SOKO_BOT_ROUTE } from "@/lib/soko-bot/constants";
import { cn } from "@/lib/utils";

const VISIBILITIES = ["PRIVATE", "BUSY", "SHARED"] as const;

export function CalendarConnections({
  connections: initial,
}: {
  connections: CalendarConnection[];
}) {
  const t = useTranslations("App.Calendar");
  const router = useRouter();
  const [connections, setConnections] = useState(initial);

  async function setVisibility(
    connection: CalendarConnection,
    visibility: CalendarConnection["calendarVisibility"],
  ) {
    const before = connections;
    setConnections((rows) =>
      rows.map((row) =>
        row.id === connection.id
          ? { ...row, calendarVisibility: visibility }
          : row,
      ),
    );
    try {
      await patchWorkspacesCalendarConnectionsById({
        client: getBrowserCoreClient(),
        throwOnError: true,
        path: { id: connection.id },
        body: { calendarVisibility: visibility },
      });
      toast.success(
        t("visibility.saved", { visibility: t(`visibility.${visibility}`) }),
      );
      router.refresh();
    } catch {
      setConnections(before);
      toast.error(t("visibility.failed"));
    }
  }

  return (
    <div className="flex w-full flex-col gap-4">
      <div>
        <h1 className="text-lg font-semibold">{t("connections.title")}</h1>
        <p className="text-muted-foreground mt-1 max-w-prose text-sm">
          {t("connections.description")}
        </p>
      </div>
      <div className={cn(HOLDER_CLASS, "grid gap-2 p-2 md:grid-cols-2")}>
        {connections.length === 0 ? (
          <div className={cn(HOLDER_ITEM_CLASS, "p-6 text-sm md:col-span-2")}>
            <p>{t("connections.none")}</p>
            <Button asChild className="mt-3" size="sm" variant="default">
              <Link href={SOKO_BOT_ROUTE}>{t("connections.connect")}</Link>
            </Button>
          </div>
        ) : null}
        {connections.map((connection) => (
          <section
            className={cn(HOLDER_ITEM_CLASS, "flex flex-col gap-3 p-4")}
            data-testid="calendar-connection"
            key={connection.id}
            style={layerStyle("meetings")}
          >
            <div className="flex items-center gap-2">
              <i
                aria-hidden
                className="calendar-swatch inline-block size-2.5 rounded-xs"
              />
              <h2 className="text-sm font-medium">{connection.name}</h2>
              <span className="text-muted-foreground ms-auto text-2xs">
                {t("connections.hiddenCount", {
                  count: connection.hiddenEventCount,
                })}
              </span>
            </div>
            <RadioGroup
              className="gap-1.5"
              onValueChange={(value) =>
                void setVisibility(
                  connection,
                  value as CalendarConnection["calendarVisibility"],
                )
              }
              value={connection.calendarVisibility}
            >
              {VISIBILITIES.map((value) => (
                <label
                  className={cn(
                    "border-border grid cursor-pointer grid-cols-[16px_1fr] gap-2.5 rounded-lg border px-3 py-2 text-sm",
                    connection.calendarVisibility === value &&
                      "border-foreground",
                  )}
                  key={value}
                >
                  <RadioGroupItem className="mt-0.5" value={value} />
                  <span>
                    <b className="block font-medium">
                      {t(`visibility.${value}`)}
                    </b>
                    <span className="text-muted-foreground text-xs">
                      {t(`visibility.${value}_hint`)}
                    </span>
                  </span>
                </label>
              ))}
            </RadioGroup>
          </section>
        ))}
      </div>
      <p className="text-muted-foreground max-w-prose text-xs">
        {t("connections.note")}
      </p>
    </div>
  );
}
