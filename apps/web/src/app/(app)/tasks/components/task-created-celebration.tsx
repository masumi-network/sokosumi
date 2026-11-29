"use client";

import { ArrowRight, Check, Clock } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { useId, useRef } from "react";
import { COLUMN_STATUS_COLORS } from "@/app/tasks/types/task-board";
import { Button } from "@/components/ui/button";
import { ConfettiBurst } from "@/components/ui/confetti-burst";
import { useFocusWhen } from "@/hooks/effects/use-focus-when";
import { cn } from "@/lib/utils";

export type CelebrationTaskStatus = "DRAFT" | "QUEUED" | "READY";

type CelebrationColumnId = "backlog" | "todo" | "celebration-scheduled";

/** Matches removed kanban `scheduled` column dot color for unchanged celebration UI. */
const CELEBRATION_SCHEDULED_DOT = "bg-foreground";

interface TaskCreatedCelebrationProps {
  name: string;
  status: CelebrationTaskStatus;
  statusLabel: string;
  scheduleLabel?: string;
  labels: {
    taskCreated: string;
    /** What happens next, per status: a Draft does not start on its own. */
    taskCreatedHint?: Record<CelebrationTaskStatus, string>;
    goToTask: string;
    createAnother?: string;
  };
  onGoToTask: () => void;
  onCreateAnother?: () => void;
}

// A 3-column slice of the real kanban board (matching its column dot colors).
// A DRAFT task lands in "Backlog", READY in "To Do", QUEUED in "Scheduled".
const COLUMNS: Array<{ id: CelebrationColumnId; dot: string }> = [
  { id: "backlog", dot: COLUMN_STATUS_COLORS.backlog },
  { id: "todo", dot: COLUMN_STATUS_COLORS.todo },
  { id: "celebration-scheduled", dot: CELEBRATION_SCHEDULED_DOT },
];

const STATUS_COLUMN_INDEX: Record<CelebrationTaskStatus, number> = {
  DRAFT: 0,
  READY: 1,
  QUEUED: 2,
};

const STATUS_CARD_STYLES: Record<
  CelebrationTaskStatus,
  { badge: string; dot: string }
> = {
  DRAFT: {
    badge: "bg-muted text-muted-foreground",
    dot: COLUMN_STATUS_COLORS.backlog,
  },
  READY: {
    badge: "bg-quinary text-foreground",
    dot: COLUMN_STATUS_COLORS.todo,
  },
  QUEUED: {
    badge: "bg-muted text-foreground",
    dot: CELEBRATION_SCHEDULED_DOT,
  },
};

export function TaskCreatedCelebration({
  name,
  status,
  statusLabel,
  scheduleLabel,
  labels,
  onGoToTask,
  onCreateAnother,
}: TaskCreatedCelebrationProps) {
  const reduceMotion = useReducedMotion();
  const targetIndex = STATUS_COLUMN_INDEX[status];
  const cardStyles = STATUS_CARD_STYLES[status];
  const isQueued = status === "QUEUED";
  const confettiLeft = `${((targetIndex + 0.5) / COLUMNS.length) * 100}%`;
  const messageId = useId();
  const goToTaskRef = useRef<HTMLButtonElement>(null);
  // The form that had focus is gone. Move focus to the next step; its
  // description reads "Task created" and what happens next.
  useFocusWhen(goToTaskRef, true, { deferToFrame: true });

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-7 px-6 py-10 text-center md:px-8">
      {/* Mini taskboard — the new task drops into its column */}
      <div className="relative w-full max-w-md">
        {/* Confetti over the landing column */}
        {reduceMotion ? null : (
          <ConfettiBurst
            className="pointer-events-none absolute top-10 z-10"
            style={{ left: confettiLeft }}
          />
        )}

        <div className="grid grid-cols-3 gap-2.5">
          {COLUMNS.map((col, index) => {
            const isTarget = index === targetIndex;
            return (
              <div
                key={col.id}
                className="border-border bg-card-background flex flex-col gap-2 rounded-xl border p-2"
              >
                {/* Column header */}
                <div className="flex items-center gap-1.5 px-0.5 pt-0.5">
                  <span className={cn("size-1.5 rounded-full", col.dot)} />
                  <span className="bg-quaternary h-1.5 w-8 rounded-full" />
                </div>

                {isTarget ? (
                  <motion.div
                    className="border-border bg-background relative space-y-1.5 rounded-lg border p-2 text-left shadow-sm"
                    initial={
                      reduceMotion ? false : { y: -18, scale: 0.95, opacity: 0 }
                    }
                    animate={{ y: 0, scale: 1, opacity: 1 }}
                    transition={
                      reduceMotion
                        ? { duration: 0 }
                        : {
                            type: "spring",
                            stiffness: 360,
                            damping: 22,
                            delay: 0.15,
                          }
                    }
                  >
                    <span
                      className={cn(
                        "inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-2xs font-medium",
                        cardStyles.badge,
                      )}
                    >
                      <span
                        className={cn(
                          "size-1 rounded-full",
                          cardStyles.dot,
                          isQueued && !reduceMotion && "animate-pulse",
                        )}
                      />
                      {statusLabel}
                    </span>
                    <p className="text-foreground line-clamp-2 text-2xs leading-snug font-medium">
                      {name}
                    </p>
                    {isQueued && scheduleLabel ? (
                      <div className="text-muted-foreground flex min-w-0 items-center gap-1 text-2xs leading-none">
                        <Clock className="size-2.5 shrink-0" aria-hidden />
                        <span className="truncate">{scheduleLabel}</span>
                      </div>
                    ) : null}
                    {/* Settle highlight */}
                    {reduceMotion ? null : (
                      <motion.span
                        aria-hidden
                        className="ring-border pointer-events-none absolute inset-0 rounded-lg ring-2"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: [0, 1, 0] }}
                        transition={{ duration: 0.9, delay: 0.3 }}
                      />
                    )}
                    {/* Status pop */}
                    <motion.span
                      aria-hidden
                      className="bg-primary text-primary-foreground absolute -top-1.5 -right-1.5 flex size-4 items-center justify-center rounded-full shadow-sm"
                      initial={reduceMotion ? false : { scale: 0 }}
                      animate={{ scale: 1 }}
                      transition={
                        reduceMotion
                          ? { duration: 0 }
                          : {
                              type: "spring",
                              stiffness: 500,
                              damping: 18,
                              delay: 0.55,
                            }
                      }
                    >
                      {isQueued ? (
                        <Clock className="size-2.5" strokeWidth={2.5} />
                      ) : (
                        <Check className="size-2.5" strokeWidth={3} />
                      )}
                    </motion.span>
                  </motion.div>
                ) : (
                  <div className="border-border bg-card-background space-y-1.5 rounded-lg border p-2 opacity-50">
                    <span className="bg-quaternary block h-1 w-6 rounded-full" />
                    <span className="bg-quaternary block h-1 w-full rounded-full" />
                  </div>
                )}

                {/* Faint card to give each column some weight */}
                <div className="border-border bg-card-background space-y-1.5 rounded-lg border p-2 opacity-40">
                  <span className="bg-quaternary block h-1 w-6 rounded-full" />
                  <span className="bg-quaternary block h-1 w-3/4 rounded-full" />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <motion.div
        className="space-y-2"
        initial={reduceMotion ? false : { opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: reduceMotion ? 0 : 0.6, duration: 0.4 }}
      >
        <h3
          id={`${messageId}-title`}
          className="text-foreground text-lg font-semibold tracking-tight"
        >
          {labels.taskCreated}
        </h3>
        {labels.taskCreatedHint ? (
          <p id={`${messageId}-hint`} className="text-muted-foreground text-sm">
            {labels.taskCreatedHint[status]}
          </p>
        ) : null}
      </motion.div>

      <motion.div
        className="flex w-full max-w-xs flex-col gap-2"
        initial={reduceMotion ? false : { opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: reduceMotion ? 0 : 0.68, duration: 0.4 }}
      >
        <Button
          ref={goToTaskRef}
          type="button"
          className="w-full"
          aria-describedby={
            labels.taskCreatedHint
              ? `${messageId}-title ${messageId}-hint`
              : `${messageId}-title`
          }
          onClick={onGoToTask}
        >
          {labels.goToTask}
          <ArrowRight className="size-4" aria-hidden />
        </Button>
        {onCreateAnother ? (
          <Button
            type="button"
            variant="ghost"
            className="w-full"
            onClick={onCreateAnother}
          >
            {labels.createAnother}
          </Button>
        ) : null}
      </motion.div>
    </div>
  );
}
