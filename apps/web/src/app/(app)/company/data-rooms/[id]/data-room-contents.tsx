"use client";

import type { DataRoomTreeRow } from "@sokosumi/core-client";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, File, Folder, Upload } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import {
  dataRoomRefusal,
  saveDataRoomOrder,
} from "@/lib/utils/data-room.client";
import { uploadDriveFile } from "@/lib/utils/drive-file-upload.client";
import type { FileStore } from "@/lib/utils/file-search.client";
import { invalidateDrive } from "@/queries/drive";
import { DataRoomChecklist } from "./data-room-checklist";

function parentOf(path: string): string {
  return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
}

/**
 * Moves one row before or after its neighbour in the same folder, carrying a
 * folder's contents with it. Returns the rows in their new order.
 */
export function moveRow(
  rows: readonly DataRoomTreeRow[],
  path: string,
  direction: -1 | 1,
): DataRoomTreeRow[] {
  const moved = rows.find((row) => row.path === path);
  if (!moved) return [...rows];
  // Folders always come before files, so a row only trades with its kind.
  const siblings = rows.filter(
    (row) => parentOf(row.path) === parentOf(path) && row.kind === moved.kind,
  );
  const index = siblings.findIndex((row) => row.path === path);
  const target = siblings[index + direction];
  if (!target) return [...rows];
  const block = (start: string) =>
    rows.filter(
      (row) => row.path === start || row.path.startsWith(`${start}/`),
    );
  const moving = block(path);
  const other = block(target.path);
  const rest = rows.filter(
    (row) => !moving.includes(row) && !other.includes(row),
  );
  const anchor = rows.indexOf(direction === -1 ? other[0] : moving[0]);
  const before = rest.filter((row) => rows.indexOf(row) < anchor);
  const after = rest.filter((row) => rows.indexOf(row) >= anchor);
  return [
    ...before,
    ...(direction === -1 ? [...moving, ...other] : [...other, ...moving]),
    ...after,
  ];
}

/**
 * The order being edited, brought up to date with the room's files: rows that
 * are gone drop out, and new ones go after the row they follow in the room,
 * so an upload shows without losing an unsaved order.
 */
export function mergeOrder(
  order: readonly DataRoomTreeRow[],
  rows: readonly DataRoomTreeRow[],
): DataRoomTreeRow[] {
  const fresh = new Map(rows.map((row) => [row.path, row]));
  const merged = order.flatMap((row) => fresh.get(row.path) ?? []);
  const placed = new Set(merged.map((row) => row.path));
  rows.forEach((row, index) => {
    if (placed.has(row.path)) return;
    const before = rows[index - 1]?.path;
    const at = before
      ? merged.findIndex((other) => other.path === before) + 1
      : 0;
    merged.splice(at, 0, row);
    placed.add(row.path);
  });
  return merged;
}

/** Positions from 1 within each folder, in the order shown. */
export function orderEntries(
  rows: readonly DataRoomTreeRow[],
): { path: string; position: number }[] {
  const counters = new Map<string, number>();
  return rows.map((row) => {
    const parent = parentOf(row.path);
    const position = (counters.get(parent) ?? 0) + 1;
    counters.set(parent, position);
    return { path: row.path, position };
  });
}

export function DataRoomContents({
  store,
  roomId,
  folderPath,
  rows,
}: {
  store: FileStore;
  roomId: string;
  /** The room's folder in Files, where uploads from here land. */
  folderPath: string;
  rows: DataRoomTreeRow[];
}) {
  const t = useTranslations("App.Drive.DataRoom.Contents");
  const queryClient = useQueryClient();
  const [edited, setOrder] = useState(rows);
  const order = mergeOrder(edited, rows);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const changed = order.some((row, index) => row.path !== rows[index]?.path);

  // The room is its folder in Files: an upload here is an upload there.
  // A FileList is live: the input's reset below empties it, so copy it first.
  // `subfolder`, relative to the room, is a checklist item's folder.
  async function upload(files: File[], subfolder?: string) {
    if (!subfolder) setUploading(true);
    let failed = 0;
    for (const file of files) {
      try {
        await uploadDriveFile(file, {
          ...(store.scope === "org"
            ? { scope: "org", organizationId: store.organizationId ?? "" }
            : { scope: "me" }),
          folder: subfolder ? `${folderPath}/${subfolder}` : folderPath,
        });
      } catch {
        failed += 1;
      }
    }
    void invalidateDrive(queryClient, store);
    if (!subfolder) setUploading(false);
    if (failed > 0) toast.error(t("uploadFailed", { count: failed }));
    else toast.success(t("uploaded", { count: files.length }));
  }

  const uploadControl = (
    <>
      <input
        ref={fileInput}
        type="file"
        multiple
        className="sr-only"
        aria-label={t("upload")}
        onChange={(event) => {
          if (event.target.files?.length)
            void upload(Array.from(event.target.files));
          event.target.value = "";
        }}
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        loading={uploading}
        onClick={() => fileInput.current?.click()}
      >
        <Upload aria-hidden className="size-4" />
        {t("upload")}
      </Button>
    </>
  );

  const checklist = <DataRoomChecklist rows={rows} onUpload={upload} />;

  if (rows.length === 0)
    return (
      <div className="grid min-w-0 gap-2">
        {checklist}
        <div
          className={cn(
            HOLDER_ITEM_CLASS,
            "grid justify-items-start gap-3 p-4",
          )}
        >
          <p className="text-muted-foreground text-sm">{t("empty")}</p>
          {uploadControl}
        </div>
      </div>
    );

  return (
    <div className="grid min-w-0 gap-2">
      {checklist}
      <div className="flex flex-wrap items-center gap-2 px-1">
        <p className="text-muted-foreground min-w-0 flex-1 text-sm">
          {t("hint")}
        </p>
        {uploadControl}
      </div>
      <ul className={cn(HOLDER_ITEM_CLASS, "divide-border min-w-0 divide-y")}>
        {order.map((row) => {
          const Icon = row.kind === "folder" ? Folder : File;
          return (
            <li
              key={row.path}
              className="flex min-w-0 items-center gap-2 py-1.5 pe-2"
              style={{ paddingInlineStart: `${16 + row.depth * 16}px` }}
            >
              <Icon
                aria-hidden
                className="text-muted-foreground size-4 shrink-0"
              />
              <span className="min-w-0 flex-1 truncate text-sm">
                {row.name}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-10 md:size-8"
                aria-label={t("moveUp", { name: row.name })}
                onClick={() => setOrder(moveRow(order, row.path, -1))}
              >
                <ArrowUp aria-hidden className="size-4" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-10 md:size-8"
                aria-label={t("moveDown", { name: row.name })}
                onClick={() => setOrder(moveRow(order, row.path, 1))}
              >
                <ArrowDown aria-hidden className="size-4" />
              </Button>
            </li>
          );
        })}
      </ul>
      <Button
        type="button"
        className="justify-self-start"
        loading={busy}
        disabled={!changed}
        onClick={async () => {
          setBusy(true);
          try {
            await saveDataRoomOrder({
              store,
              roomId,
              entries: orderEntries(order),
            });
            void invalidateDrive(queryClient, store);
            toast.success(t("saved"));
          } catch (error) {
            toast.error(dataRoomRefusal(error) ?? t("saveFailed"));
          } finally {
            setBusy(false);
          }
        }}
      >
        {t("save")}
      </Button>
    </div>
  );
}
