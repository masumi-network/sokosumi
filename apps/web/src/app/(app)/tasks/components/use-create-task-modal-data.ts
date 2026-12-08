"use client";

import { useState } from "react";
import { toast } from "sonner";
import { loadCreateTaskModalData } from "@/app/tasks/actions";
import type { TaskFormInitialDesignMdAttachment } from "@/app/tasks/components/task-form";
import type { ProjectFilterOption } from "@/app/tasks/utils/tasks-filters";
import { useScopedQuery } from "@/queries/scoped-queries";

export interface LoadedCreateTaskModalData {
  agentNameById: Map<string, string>;
  designMdAttachment: TaskFormInitialDesignMdAttachment | null;
  projectOptions: ProjectFilterOption[];
}

export interface UseCreateTaskModalDataOptions {
  ownsCreateData: boolean;
  isLoadingOptions: boolean;
  open: boolean;
  initialCreateTaskOpen: boolean;
  tTasksErrors: (key: "loadCreateTask") => string;
}

let nextCreateTaskModalMountId = 0;

/**
 * Lazily loads agent names, design.md attachment, and project options the
 * first time `CreateTaskModal` opens without caller-owned create data. Loaded
 * data stays for the life of the modal; a failed load toasts and is tried
 * again on the next open.
 */
export function useCreateTaskModalData({
  ownsCreateData,
  isLoadingOptions,
  open,
  initialCreateTaskOpen,
  tTasksErrors,
}: UseCreateTaskModalDataOptions): LoadedCreateTaskModalData | null {
  // Per modal instance, like the state it replaces: another modal, or one
  // opened after a workspace switch, never reuses this answer.
  const [mountId] = useState(() => ++nextCreateTaskModalMountId);
  const createData = useScopedQuery({
    scope: mountId,
    queryKey: ["create-task-modal-data"],
    queryFn: async () => {
      const data = await loadCreateTaskModalData();
      return {
        agentNameById: new Map(Object.entries(data.agentNameById)),
        designMdAttachment: data.designMdAttachment,
        projectOptions: data.projectOptions,
      };
    },
    enabled:
      !ownsCreateData && !isLoadingOptions && (open || initialCreateTaskOpen),
    // Kept while the modal lives, Activity hide included; read once.
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
    onError: () => {
      toast.error(tTasksErrors("loadCreateTask"));
    },
  });
  return createData.data ?? null;
}
