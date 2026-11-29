"use client";

import { TaskStatus } from "@sokosumi/core-client";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import type { ProjectFilterOption } from "@/app/tasks/utils/tasks-filters";
import type { CoworkerOption } from "@/lib/types/coworker";
import type {
  TaskFormInitialDesignMdAttachment,
  TaskFormLabels,
} from "./task-form";
import { TaskForm } from "./task-form";
import { TaskFormModal } from "./task-form-modal";
import type { TaskFormTagPrefill } from "./task-form-types";

interface TaskEditModalProps {
  taskId: string;
  title: string;
  initialValues: TaskFormTagPrefill & {
    name: string;
    description: string;
    assigneeId: string;
    assigneeSokoBotId?: string | null;
    assigneeUserId?: string | null;
    projectId?: string | null;
    status: TaskStatus;
    selectableStatuses: readonly TaskStatus[];
    runAt?: string | null;
  };
  coworkerOptions: CoworkerOption[];
  projectOptions: ProjectFilterOption[];
  agentNameById: Map<string, string>;
  labels: TaskFormLabels;
  initialDesignMdAttachment?: TaskFormInitialDesignMdAttachment | null;
}

export function TaskEditModal({
  taskId,
  title,
  initialValues,
  coworkerOptions,
  projectOptions,
  agentNameById,
  labels,
  initialDesignMdAttachment = null,
}: TaskEditModalProps) {
  const router = useRouter();
  const pathname = usePathname();
  const [isDismissDisabled, setIsDismissDisabled] = useState(false);
  // Path may be an identifier slug (`/tasks/SOK-12-fix-login/edit`) while
  // `taskId` is the uuid used for PATCH. Close by stripping `/edit`.
  const handleClose = useCallback(() => {
    const detailPath = pathname.endsWith("/edit")
      ? pathname.slice(0, -"/edit".length)
      : `/tasks/${taskId}`;
    router.replace(detailPath);
  }, [pathname, router, taskId]);

  const isOpen = pathname.endsWith("/edit");

  return (
    <TaskFormModal
      open={isOpen}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) handleClose();
      }}
      title={title}
      cancelLabel={labels.cancel}
      isDismissDisabled={isDismissDisabled}
      // Radix focuses the first button, Cancel, so Enter or Space right after
      // opening closed the dialog. Start in the title instead.
      onOpenAutoFocus={(event) => {
        const title = (
          event.currentTarget as HTMLElement | null
        )?.querySelector<HTMLElement>("#task-name");
        if (!title) return;
        event.preventDefault();
        title.focus();
      }}
    >
      <TaskForm
        // Next keeps a closed edit route mounted but hidden, with the draft
        // in it. Each opening is a new navigation with a new bfcacheId, so
        // Edit starts from the saved task, not from an edit that was cancelled.
        key={router.bfcacheId}
        mode="edit"
        showCancel={false}
        labels={labels}
        coworkerOptions={coworkerOptions}
        projectOptions={projectOptions}
        agentNameById={agentNameById}
        taskId={taskId}
        initialValues={initialValues}
        initialDesignMdAttachment={initialDesignMdAttachment}
        onCancel={handleClose}
        onSubmittingChange={setIsDismissDisabled}
        onSuccess={handleClose}
      />
    </TaskFormModal>
  );
}
