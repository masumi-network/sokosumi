"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { ActionResultDto } from "@/lib/actions/action-result";
import {
  markSeoAlertHandledAction,
  reopenSeoAlertAction,
} from "@/lib/actions/admin-seo-alerts/action";
import type { ActionError } from "@/lib/actions/errors/action-error";
import type { SeoAlertHandledBody } from "@/lib/services/admin-seo-alerts.service";

/** Core keeps at most this many characters of a note. */
const NOTE_MAX_LENGTH = 500;

export interface SeoAlertHandledLabels {
  note: string;
  markHandled: string;
  reopen: string;
  clearHandling: string;
  saving: string;
  failed: string;
  help: string;
}

/**
 * Marks an alert handled with an optional note, or reopens a handled one. A reopened
 * alert can also drop its earlier handling. The action refreshes this page's data;
 * the form shows only pending and error.
 */
export function SeoAlertHandledForm({
  id,
  runId,
  reasons,
  seenAt,
  earlierNote,
  handled,
  labels,
}: {
  id: string;
  /** Sent exactly as the row shows them, so a newer run or reason reopens the alert. */
  runId: string;
  reasons: SeoAlertHandledBody["reasons"];
  /** The `at` of the handling the page shows, so Core refuses a write over a handling staff did not see. */
  seenAt: Date | null;
  /** The note of a reopened alert's earlier handling, to start the new note from. */
  earlierNote: string | null;
  /** Who handled it and when, already written out, or null for an open alert. */
  handled: { summary: string; note: string | null } | null;
  labels: SeoAlertHandledLabels;
}) {
  const [note, setNote] = useState(earlierNote ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const noteId = `seo-alert-note-${id}`;

  function submit(call: () => Promise<ActionResultDto<void, ActionError>>) {
    setError(null);
    startTransition(async () => {
      try {
        const result = await call();
        if (result.ok) setNote("");
        else setError(result.error.message || labels.failed);
      } catch {
        setError(labels.failed);
      }
    });
  }

  return (
    <div className="space-y-2">
      {handled ? (
        <>
          <p className="text-sm">{handled.summary}</p>
          {handled.note && (
            <p className="text-muted-foreground text-sm whitespace-pre-wrap">
              {handled.note}
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() =>
              seenAt && submit(() => reopenSeoAlertAction({ id, seenAt }))
            }
          >
            {pending ? labels.saving : labels.reopen}
          </Button>
        </>
      ) : (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            submit(() =>
              markSeoAlertHandledAction({ id, runId, reasons, note, seenAt }),
            );
          }}
        >
          <Label htmlFor={noteId}>{labels.note}</Label>
          <Textarea
            id={noteId}
            value={note}
            maxLength={NOTE_MAX_LENGTH}
            onChange={(event) => setNote(event.target.value)}
            className="bg-background max-w-xl"
          />
          <p className="text-muted-foreground text-xs">{labels.help}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={pending}>
              {pending ? labels.saving : labels.markHandled}
            </Button>
            {seenAt && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={pending}
                onClick={() =>
                  submit(() => reopenSeoAlertAction({ id, seenAt }))
                }
              >
                {labels.clearHandling}
              </Button>
            )}
          </div>
        </form>
      )}
      <p role="alert" className="text-destructive text-sm">
        {error}
      </p>
    </div>
  );
}
