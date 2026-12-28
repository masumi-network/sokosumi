"use client";

import {
  type DragEndEvent,
  type DragStartEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import type { TaskStatus } from "@sokosumi/core-client";
import {
  CORE_API_ERROR_KINDS,
  userTaskStatusTransitionRequiresComment,
} from "@sokosumi/utils";
import { useRouter } from "next/navigation";
import type { useTranslations } from "next-intl";
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { toast } from "sonner";
import type {
  KanbanColumnId,
  PendingMove,
  TasksBoardDataState,
  TaskWithCoworker,
} from "@/app/tasks/types/task-board";
import { useGlobalModalsContext } from "@/components/modals/global-modals-context";
import { setTaskStatusFromDrag } from "@/lib/actions/task/action";
import type { TaskMutationErrorKind } from "@/lib/utils/task-mutation-error-kinds";
import { shouldRollbackBoardReopenOnDismiss } from "./task-board-reopen";
import {
  isDnDDragColumn,
  isDnDDropColumn,
  isTaskDnDDraggable,
  statusForColumn,
} from "./task-dnd";
import type { TasksViewProps } from "./tasks-view";

interface PendingBoardReopen {
  taskId: string;
  assigneeName: string;
  fromColumn: KanbanColumnId;
  toColumn: KanbanColumnId;
  previousStatus: TaskStatus;
  previousStatusSince: string | undefined;
  desiredStatus: TaskStatus;
  moveVersion: number;
}

interface TasksBoardDragInput {
  items: TaskWithCoworker[];
  itemsRef: RefObject<TaskWithCoworker[]>;
  aliveRef: RefObject<boolean>;
  pendingMoveByTaskIdRef: RefObject<Map<string, PendingMove>>;
  setBoardData: Dispatch<SetStateAction<TasksBoardDataState>>;
  labels: TasksViewProps["labels"];
  tTasks: ReturnType<typeof useTranslations<"App.Tasks">>;
}

export function useTasksBoardDrag({
  items,
  itemsRef,
  aliveRef,
  pendingMoveByTaskIdRef,
  setBoardData,
  labels,
  tTasks,
}: TasksBoardDragInput) {
  const router = useRouter();
  const { showCalendarClientUpgradeModal } = useGlobalModalsContext();
  /**
   * The board already restored the card by the time this runs. A refused move
   * gets the status error; only a stale client gets the reload modal.
   */
  const reportDragRejection = (kind: TaskMutationErrorKind) => {
    if (!aliveRef.current) return;
    if (kind === CORE_API_ERROR_KINDS.STATUS_NOT_SELECTABLE) {
      toast.error(tTasks("Errors.updateStatus"));
      return;
    }
    if (kind === CORE_API_ERROR_KINDS.TASK_STATUS_CONFLICT) {
      toast.error(tTasks("Errors.statusChanged"));
      router.refresh();
      return;
    }
    showCalendarClientUpgradeModal();
  };
  const [activeDragTaskId, setActiveDragTaskId] = useState<string | null>(null);
  const [activeDragRect, setActiveDragRect] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const [pendingBoardReopen, setPendingBoardReopen] =
    useState<PendingBoardReopen | null>(null);
  const [reopenComment, setReopenComment] = useState("");
  const [isReopenPending, startReopenTransition] = useTransition();
  const [_isPending, startTransition] = useTransition();
  const moveVersionRef = useRef(0);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 8 },
    }),
  );

  const handleDragStart = (event: DragStartEvent) => {
    if (!aliveRef.current) return;
    const activeId = event.active.id;
    if (typeof activeId !== "string") return;

    const initialRect = event.active.rect.current.initial;
    const translatedRect = event.active.rect.current.translated;
    const currentRect = translatedRect ?? initialRect;

    setActiveDragTaskId(activeId);
    setActiveDragRect(
      currentRect
        ? {
            width: currentRect.width,
            height: currentRect.height,
          }
        : null,
    );
  };

  const handleDragCancel = () => {
    setActiveDragTaskId(null);
    setActiveDragRect(null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveDragTaskId(null);
    setActiveDragRect(null);
    if (!aliveRef.current) return;

    const activeId = event.active.id;
    const overId = event.over?.id;
    if (typeof activeId !== "string" || typeof overId !== "string") return;

    const draggedTask = itemsRef.current.find((task) => task.id === activeId);
    if (!draggedTask || !isTaskDnDDraggable(draggedTask)) {
      return;
    }

    const toColumn = overId as KanbanColumnId;
    if (!isDnDDropColumn(toColumn)) return;

    const fromColumn = event.active.data.current?.columnId as
      | KanbanColumnId
      | undefined;
    if (
      !fromColumn ||
      !isDnDDragColumn(fromColumn) ||
      fromColumn === toColumn
    ) {
      return;
    }

    const desiredStatus = statusForColumn(toColumn);
    if (!desiredStatus) return;

    // Preserve the task's prior status on rollback when a drag update fails.
    const previousStatus = draggedTask.status;
    const previousStatusSince = draggedTask.statusSince;

    const moveVersion = (moveVersionRef.current += 1);
    const sourceColumn =
      pendingMoveByTaskIdRef.current.get(activeId)?.fromColumn ?? fromColumn;
    pendingMoveByTaskIdRef.current.set(activeId, {
      version: moveVersion,
      fromColumn: sourceColumn,
    });

    setBoardData((prev) => ({
      ...prev,
      items: prev.items.map((task) =>
        task.id === activeId
          ? {
              ...task,
              status: desiredStatus,
              columnId: toColumn,
              // The new status starts its clock now.
              statusSince: new Date().toISOString(),
            }
          : task,
      ),
    }));

    if (
      userTaskStatusTransitionRequiresComment(
        previousStatus,
        desiredStatus,
        draggedTask.assignee != null && draggedTask.assignee.kind !== "user",
      )
    ) {
      setReopenComment("");
      setPendingBoardReopen({
        taskId: activeId,
        assigneeName: draggedTask.assignee?.name ?? "",
        fromColumn,
        toColumn,
        previousStatus,
        previousStatusSince,
        desiredStatus,
        moveVersion,
      });
      return;
    }

    const rollbackMove = () => {
      const pendingVersion =
        pendingMoveByTaskIdRef.current.get(activeId)?.version;
      if (pendingVersion !== moveVersion) return;

      pendingMoveByTaskIdRef.current.delete(activeId);
      setBoardData((prev) => ({
        ...prev,
        items: prev.items.map((task) =>
          task.id === activeId &&
          task.columnId === toColumn &&
          task.status === desiredStatus
            ? {
                ...task,
                status: previousStatus,
                columnId: fromColumn,
                statusSince: previousStatusSince,
              }
            : task,
        ),
      }));
    };

    startTransition(async () => {
      try {
        const result = await setTaskStatusFromDrag({
          taskId: activeId,
          desiredStatus,
          expectedStatus: previousStatus,
        });
        if (!result.ok) {
          rollbackMove();
          reportDragRejection(result.error.kind);
          return;
        }
        if (
          pendingMoveByTaskIdRef.current.get(activeId)?.version === moveVersion
        ) {
          pendingMoveByTaskIdRef.current.delete(activeId);
        }
      } catch {
        rollbackMove();
        if (aliveRef.current) toast.error(labels.dragError);
      }
    });
  };

  const rollbackBoardReopen = (pending: PendingBoardReopen) => {
    const pendingVersion = pendingMoveByTaskIdRef.current.get(
      pending.taskId,
    )?.version;
    if (pendingVersion !== pending.moveVersion) return;

    pendingMoveByTaskIdRef.current.delete(pending.taskId);
    setBoardData((prev) => ({
      ...prev,
      items: prev.items.map((task) =>
        task.id === pending.taskId &&
        task.columnId === pending.toColumn &&
        task.status === pending.desiredStatus
          ? {
              ...task,
              status: pending.previousStatus,
              columnId: pending.fromColumn,
              statusSince: pending.previousStatusSince,
            }
          : task,
      ),
    }));
  };

  const handleBoardReopenOpenChange = (open: boolean) => {
    if (open) return;
    if (!shouldRollbackBoardReopenOnDismiss(isReopenPending)) return;
    if (pendingBoardReopen) {
      rollbackBoardReopen(pendingBoardReopen);
    }
    setPendingBoardReopen(null);
    setReopenComment("");
  };

  const handleBoardReopenConfirm = () => {
    if (!aliveRef.current || !pendingBoardReopen) return;

    const trimmedComment = reopenComment.trim();
    if (!trimmedComment) {
      toast.error(labels.reopenToReady.commentRequired);
      return;
    }

    const pending = pendingBoardReopen;
    startReopenTransition(async () => {
      try {
        const result = await setTaskStatusFromDrag({
          taskId: pending.taskId,
          desiredStatus: pending.desiredStatus,
          expectedStatus: pending.previousStatus,
          comment: trimmedComment,
        });
        if (!result.ok) {
          rollbackBoardReopen(pending);
          setPendingBoardReopen(null);
          setReopenComment("");
          reportDragRejection(result.error.kind);
          return;
        }
        if (
          pendingMoveByTaskIdRef.current.get(pending.taskId)?.version ===
          pending.moveVersion
        ) {
          pendingMoveByTaskIdRef.current.delete(pending.taskId);
        }
        setPendingBoardReopen(null);
        setReopenComment("");
      } catch {
        rollbackBoardReopen(pending);
        setPendingBoardReopen(null);
        setReopenComment("");
        if (aliveRef.current) toast.error(labels.dragError);
      }
    });
  };

  const activeDragTask = useMemo(
    () =>
      activeDragTaskId
        ? (items.find((task) => task.id === activeDragTaskId) ?? null)
        : null,
    [activeDragTaskId, items],
  );
  return {
    activeDragRect,
    pendingBoardReopen,
    reopenComment,
    setReopenComment,
    isReopenPending,
    sensors,
    handleDragStart,
    handleDragCancel,
    handleDragEnd,
    handleBoardReopenOpenChange,
    handleBoardReopenConfirm,
    activeDragTask,
  };
}
