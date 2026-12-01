"use client";

import type { DataRoomTreeRow } from "@sokosumi/core-client";
import { Check, Circle, Upload } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import { checklistStatus } from "./data-room-checklist-status";

export function DataRoomChecklist({
  rows,
  onUpload,
}: {
  rows: readonly DataRoomTreeRow[];
  /** Uploads into a folder of the room, given relative to the room. */
  onUpload: (files: File[], folder: string) => Promise<void>;
}) {
  const t = useTranslations("App.Drive.DataRoom.Checklist");
  const fileInput = useRef<HTMLInputElement>(null);
  // The folder the next picked files go to; set by the Upload just clicked.
  const target = useRef<string | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const items = checklistStatus(rows);
  const titleId = useId();
  const done = items.filter((item) => item.file).length;

  return (
    <section
      aria-labelledby={titleId}
      // min-w-0: a truncated file name must not widen the grid past a phone.
      className={cn(HOLDER_ITEM_CLASS, "grid min-w-0 gap-1 p-3")}
    >
      <div className="flex flex-wrap items-baseline gap-x-2 px-1">
        <h2 id={titleId} className="text-sm font-semibold">
          {t("title")}
        </h2>
        <p className="text-muted-foreground text-xs tabular-nums">
          {t("progress", { done, total: items.length })}
        </p>
      </div>
      <p className="text-muted-foreground px-1 text-xs text-pretty">
        {t("hint")}
      </p>
      <input
        ref={fileInput}
        type="file"
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={async (event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          const folder = target.current;
          if (!folder || files.length === 0) return;
          setUploading(folder);
          try {
            await onUpload(files, folder);
          } finally {
            setUploading(null);
          }
        }}
      />
      <ul className="divide-border min-w-0 divide-y">
        {items.map((item) => (
          <li
            key={item.id}
            className="flex min-h-12 min-w-0 items-center gap-3 px-1 py-1.5"
          >
            {item.file ? (
              // Filled, so a done row reads apart from the open circles at a glance.
              <span
                aria-hidden
                className="bg-foreground text-background flex size-4 shrink-0 items-center justify-center rounded-full"
              >
                <Check className="size-3" strokeWidth={3} />
              </span>
            ) : (
              <Circle
                aria-hidden
                className="text-muted-foreground size-4 shrink-0"
              />
            )}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-sm font-medium">
                {t(`items.${item.id}.title`)}
                <span className="sr-only">
                  {`: ${item.file ? t("present") : t("missing")}`}
                </span>
              </span>
              <span
                className={cn(
                  "text-muted-foreground text-xs",
                  item.file ? "truncate" : "text-pretty",
                )}
              >
                {item.file ??
                  (uploading === item.folder
                    ? t("uploading")
                    : t(`items.${item.id}.hint`))}
              </span>
            </span>
            {item.file ? null : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="max-md:size-10"
                loading={uploading === item.folder}
                disabled={uploading !== null}
                aria-label={t("upload", { item: t(`items.${item.id}.title`) })}
                onClick={() => {
                  target.current = item.folder;
                  fileInput.current?.click();
                }}
              >
                <Upload aria-hidden className="size-4" />
                <span className="max-md:sr-only">{t("uploadShort")}</span>
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
