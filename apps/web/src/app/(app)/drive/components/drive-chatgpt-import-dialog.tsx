"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRef, useState } from "react";

import {
  type ChatgptConversation,
  chatgptConversationEntries,
  readChatgptExport,
} from "@/app/drive/chatgpt-export";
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
import {
  DRIVE_FOLDER_UPLOAD_MAX_FILES,
  type DriveUploadEntry,
} from "@/lib/utils/drive-folder-upload";

/**
 * Pick ChatGPT's data export, tick chats, and hand one Markdown file per
 * chat to the Files upload, which puts them in a ChatGPT folder.
 */
export function DriveChatgptImportDialog({
  open,
  onOpenChange,
  onImport,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImport: (entries: DriveUploadEntry[]) => void;
}) {
  const t = useTranslations("App.Drive.ChatgptImport");
  const inputRef = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  // null: nothing picked yet; false: the picked file was not an export.
  const [conversations, setConversations] = useState<
    ChatgptConversation[] | false | null
  >(null);

  function close(next: boolean) {
    if (reading) return;
    if (!next) setConversations(null);
    onOpenChange(next);
  }

  async function handlePicked(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setReading(true);
    try {
      setConversations((await readChatgptExport(file)) ?? false);
    } finally {
      setReading(false);
    }
  }

  function handleImport(picked: ChatgptConversation[]) {
    onImport(
      chatgptConversationEntries(picked, {
        you: t("you"),
        chatgpt: "ChatGPT",
        untitled: t("untitled"),
      }),
    );
    close(false);
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto overscroll-contain sm:max-w-lg">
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
        {conversations && conversations.length > 0 ? (
          <ChatPicker
            conversations={conversations}
            onCancel={() => close(false)}
            onImport={handleImport}
          />
        ) : (
          <>
            <div className="flex flex-col items-start gap-3">
              <Button
                type="button"
                variant="primary"
                loading={reading}
                onClick={() => inputRef.current?.click()}
              >
                {t("pickFile")}
              </Button>
              {conversations !== null ? (
                <p role="alert" className="text-semantic-destructive text-sm">
                  {conversations === false ? t("notAnExport") : t("noChats")}
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => close(false)}
              >
                {t("cancel")}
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
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(conversations.map((c) => c.id)),
  );
  const [query, setQuery] = useState("");

  const needle = query.trim().toLowerCase();
  const shown = conversations.filter((c) =>
    c.title.toLowerCase().includes(needle),
  );
  const shownSelected = shown.filter((c) => selected.has(c.id)).length;
  const picked = conversations.filter((c) => selected.has(c.id));
  const tooMany = picked.length > DRIVE_FOLDER_UPLOAD_MAX_FILES;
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
                  <span className="truncate text-sm">
                    {c.title || t("untitled")}
                  </span>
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
          <p role="alert" className="text-semantic-destructive text-sm">
            {t("tooMany", { max: DRIVE_FOLDER_UPLOAD_MAX_FILES })}
          </p>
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
