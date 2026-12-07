"use client";

import { CircleAlert } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useRef, useState } from "react";

import {
  CHATGPT_IMPORT_MAX_CHATS,
  type ChatgptConversation,
  type ChatgptExportRead,
  chatgptConversationEntries,
  readChatgptExport,
} from "@/app/drive/chatgpt-export";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useAbortController } from "@/hooks/effects/use-abort-controller";
import type { DriveUploadEntry } from "@/lib/utils/drive-folder-upload";

/**
 * Pick ChatGPT's data export, tick chats, and hand one Markdown file per
 * chat to the Files upload, which puts them in a ChatGPT folder.
 */
export function DriveChatgptImportDialog({
  open,
  onOpenChange,
  onImport,
  onCloseFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImport: (entries: DriveUploadEntry[]) => void;
  /** Focus the control that opened the dialog; its menu item is gone. */
  onCloseFocus: () => void;
}) {
  const t = useTranslations("App.Drive.ChatgptImport");
  const inputRef = useRef<HTMLInputElement>(null);
  // A new pick or a close aborts the read in flight, so its result is dropped
  // and a zip stops inflating.
  const reads = useAbortController();
  const [reading, setReading] = useState(false);
  const [read, setRead] = useState<ChatgptExportRead | null>(null);
  const conversations = read?.kind === "chats" ? read.conversations : [];

  function close(next: boolean) {
    if (!next) {
      reads.abort();
      setReading(false);
      setRead(null);
    }
    onOpenChange(next);
  }

  async function handlePicked(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const controller = reads.start();
    setReading(true);
    const result = await readChatgptExport(file, controller.signal);
    if (controller.signal.aborted || !result) return;
    reads.release(controller);
    setRead(result);
    setReading(false);
  }

  function handleImport(picked: ChatgptConversation[]) {
    onImport(
      chatgptConversationEntries(
        picked,
        { you: t("you"), chatgpt: "ChatGPT" },
        conversations,
      ),
    );
    close(false);
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        className="max-h-[92dvh] overflow-y-auto overscroll-contain sm:max-w-lg"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onCloseFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <input
          ref={inputRef}
          type="file"
          accept=".zip,.json,application/zip,application/json"
          className="hidden"
          onChange={handlePicked}
          data-testid="chatgpt-import-input"
        />
        {conversations.length > 0 ? (
          <ChatPicker
            conversations={conversations}
            onCancel={() => close(false)}
            onImport={handleImport}
          />
        ) : (
          <>
            {read ? (
              <Alert variant="destructive">
                <CircleAlert aria-hidden />
                <AlertDescription>
                  {read.kind === "tooBig"
                    ? t("tooBig")
                    : read.kind === "notAnExport"
                      ? t("notAnExport")
                      : t("noChats")}
                </AlertDescription>
              </Alert>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => close(false)}
              >
                {t("cancel")}
              </Button>
              <Button
                type="button"
                variant="primary"
                loading={reading}
                onClick={() => inputRef.current?.click()}
              >
                {t("pickFile")}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ChatPicker({
  conversations,
  onCancel,
  onImport,
}: {
  conversations: ChatgptConversation[];
  onCancel: () => void;
  onImport: (picked: ChatgptConversation[]) => void;
}) {
  const t = useTranslations("App.Drive.ChatgptImport");
  const format = useFormatter();
  // Newest first, so the newest chats up to the cap start ticked.
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        conversations.slice(0, CHATGPT_IMPORT_MAX_CHATS).map((c) => c.id),
      ),
  );
  const [query, setQuery] = useState("");

  const needle = query.trim().toLowerCase();
  const titleOf = (c: ChatgptConversation) => c.title || t("untitled");
  const shown = conversations.filter((c) =>
    titleOf(c).toLowerCase().includes(needle),
  );
  const shownSelected = shown.filter((c) => selected.has(c.id)).length;
  const picked = conversations.filter((c) => selected.has(c.id));
  const tooMany = picked.length > CHATGPT_IMPORT_MAX_CHATS;
  const skippedAttachments = picked.reduce(
    (sum, c) => sum + c.skippedAttachments,
    0,
  );

  function select(ids: string[], checked: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  function meta(c: ChatgptConversation) {
    const count = t("messages", { count: c.turns.length });
    return c.createdAt
      ? `${format.dateTime(c.createdAt, { dateStyle: "medium" })} · ${count}`
      : count;
  }

  return (
    <>
      <div className="flex min-w-0 flex-col gap-3">
        <p className="text-sm" aria-live="polite">
          {t("found", { count: conversations.length })}
          {conversations.length > CHATGPT_IMPORT_MAX_CHATS
            ? ` ${t("newestTicked", { max: CHATGPT_IMPORT_MAX_CHATS })}`
            : null}
        </p>
        <Input
          type="search"
          aria-label={t("searchLabel")}
          placeholder={t("searchLabel")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <label className="flex min-h-11 items-center gap-3 px-3 text-sm font-medium">
          <Checkbox
            checked={
              shownSelected === 0
                ? false
                : shownSelected === shown.length || "indeterminate"
            }
            disabled={shown.length === 0}
            onCheckedChange={(checked) =>
              select(
                shown.map((c) => c.id),
                checked === true,
              )
            }
          />
          {t("selectAll", { count: shown.length })}
        </label>
        <ul className="flex max-h-[40dvh] flex-col divide-y overflow-y-auto overscroll-contain rounded-lg border">
          {shown.map((c) => (
            <li key={c.id}>
              <label className="flex min-h-11 items-center gap-3 px-3 py-2">
                <Checkbox
                  checked={selected.has(c.id)}
                  onCheckedChange={(checked) =>
                    select([c.id], checked === true)
                  }
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm">{titleOf(c)}</span>
                  <span className="text-muted-foreground text-xs tabular-nums">
                    {meta(c)}
                  </span>
                </span>
              </label>
            </li>
          ))}
          {shown.length === 0 ? (
            <li className="text-muted-foreground px-3 py-4 text-sm">
              {t("noMatches")}
            </li>
          ) : null}
        </ul>
        {tooMany ? (
          <Alert variant="destructive">
            <CircleAlert aria-hidden />
            <AlertDescription>
              {t("tooMany", { max: CHATGPT_IMPORT_MAX_CHATS })}
            </AlertDescription>
          </Alert>
        ) : skippedAttachments > 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("attachmentsSkipped", { count: skippedAttachments })}
          </p>
        ) : null}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t("cancel")}
        </Button>
        <Button
          type="button"
          variant="primary"
          disabled={picked.length === 0 || tooMany}
          onClick={() => onImport(picked)}
        >
          {t("import", { count: picked.length })}
        </Button>
      </DialogFooter>
    </>
  );
}
