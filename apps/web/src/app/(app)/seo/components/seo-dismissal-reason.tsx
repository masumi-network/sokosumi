"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";

/** Mirrors the Core limit on a dismissal reason. */
const DISMISSAL_REASON_MAX_LENGTH = 280;

/**
 * The owner's note on a dismissed item, with a quiet link to add or change it. Dismissing never asks for a
 * reason: this appears after the fact, in the Dismissed list, so the note is optional by construction.
 */
export function SeoDismissalReason({
  reason,
  canEdit,
  pending,
  onSave,
}: {
  reason?: string;
  canEdit: boolean;
  pending: boolean;
  onSave: (reason: string) => Promise<boolean | undefined> | Promise<void>;
}) {
  const t = useSeoResultTranslations("App.Seo");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(reason ?? "");
  if (editing) {
    return (
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={async (event) => {
          event.preventDefault();
          const value = draft.trim();
          if (!value) return;
          if ((await onSave(value)) !== false) {
            setEditing(false);
          }
        }}
      >
        <Input
          autoFocus
          value={draft}
          maxLength={DISMISSAL_REASON_MAX_LENGTH}
          aria-label={t("actions.dismissed.reasonLabel")}
          placeholder={t("actions.dismissed.reasonPlaceholder")}
          className="h-9 min-w-0 flex-1 basis-48"
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button
          type="submit"
          size="sm"
          loading={pending}
          disabled={!draft.trim()}
        >
          {t("actions.dismissed.reasonSave")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => {
            setDraft(reason ?? "");
            setEditing(false);
          }}
        >
          {t("actions.dismissed.reasonCancel")}
        </Button>
      </form>
    );
  }
  if (!reason && !canEdit) return null;
  return (
    <p className="text-muted-foreground text-xs break-words">
      {reason && (
        <span lang="en">
          {t("actions.dismissed.reasonPrefix")} {reason}{" "}
        </span>
      )}
      {canEdit && (
        <Button
          type="button"
          variant="link"
          className="hit-area text-muted-foreground h-auto p-0 text-xs"
          onClick={() => {
            setDraft(reason ?? "");
            setEditing(true);
          }}
        >
          {reason
            ? t("actions.dismissed.reasonEdit")
            : t("actions.dismissed.reasonAdd")}
        </Button>
      )}
    </p>
  );
}
