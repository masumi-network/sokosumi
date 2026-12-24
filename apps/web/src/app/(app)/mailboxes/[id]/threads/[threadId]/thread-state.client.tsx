"use client";

import type { MailboxAssignee } from "@sokosumi/core-client";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { useTranslations } from "next-intl";
import { useOptimistic, useTransition } from "react";
import { toast } from "sonner";

import { useRefreshMailboxUnread } from "@/app/components/sidebar/components/mailbox-unread.client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { changeMailboxThreadAction } from "@/lib/actions/mailbox/action";

/** Radix takes no empty value. */
const UNASSIGNED = "unassigned";

interface ThreadStateProps {
  mailboxId: string;
  threadId: string;
  assignee: MailboxAssignee;
  done: boolean;
  /** What Done covers; null where it cannot be marked done. */
  doneThrough: string | null;
  /** Who it can be assigned to; null for a reader, who only sees the state. */
  assignees: NonNullable<MailboxAssignee>[] | null;
}

/** Who takes care of the thread and whether it is done, the same for everyone. */
export function ThreadState({
  mailboxId,
  threadId,
  assignee,
  done,
  doneThrough,
  assignees,
}: ThreadStateProps) {
  const t = useTranslations("App.Mailboxes.Thread");
  const refreshUnread = useRefreshMailboxUnread();
  const [isAssigning, startAssigning] = useTransition();
  const [isMarking, startMarking] = useTransition();
  const [assigneeId, setAssigneeId] = useOptimistic(assignee?.id ?? null);
  const isPending = isAssigning || isMarking;

  if (!assignees)
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground min-w-0 [overflow-wrap:anywhere]">
          {t("assignee")}: <bdi>{assignee?.name ?? t("unassigned")}</bdi>
        </span>
        {done ? <Badge variant="outline">{t("isDone")}</Badge> : null}
      </div>
    );

  async function change(
    change: Parameters<typeof changeMailboxThreadAction>[0]["change"],
  ) {
    try {
      const result = await changeMailboxThreadAction({
        mailboxId,
        threadId,
        change,
      });
      if (result.ok) return;
      toast.error(
        t(
          result.error.kind === CORE_API_ERROR_KINDS.MAILBOX_ASSIGNEE_CHANGED
            ? "assigneeChanged"
            : "failed",
        ),
      );
    } catch {
      toast.error(t("failed"));
    }
  }

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Select
        value={assigneeId ?? UNASSIGNED}
        disabled={isPending}
        onValueChange={(value) => {
          const next = value === UNASSIGNED ? null : value;
          startAssigning(async () => {
            setAssigneeId(next);
            await change({
              assigneeUserId: next,
              expectedAssigneeUserId: assignee?.id ?? null,
            });
          });
        }}
      >
        <SelectTrigger
          size="sm"
          aria-label={t("assignee")}
          className="max-w-56 min-w-0"
        >
          <SelectValue />
        </SelectTrigger>
        {/* Portaled out of the layout's replay block, so it carries its own. */}
        <SelectContent data-sentry-block>
          <SelectItem value={UNASSIGNED}>{t("unassigned")}</SelectItem>
          {assignees.map((person) => (
            <SelectItem key={person.id} value={person.id}>
              <bdi className="truncate">{person.name}</bdi>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {done || doneThrough ? (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={isPending}
          loading={isMarking}
          onClick={() =>
            startMarking(async () => {
              await change({ doneThrough: done ? null : doneThrough });
              // Done clears the thread's unread mark for everyone.
              refreshUnread();
            })
          }
        >
          {t(done ? "reopen" : "done")}
        </Button>
      ) : null}
    </div>
  );
}
