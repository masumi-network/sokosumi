"use client";

import { hashKey, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { loadNewTaskWizardOptions } from "@/app/tasks/actions";
import {
  CreateTaskModal,
  CreateTaskModalProvider,
  type NewTaskCopyPrefill,
  useCreateTaskModal,
} from "@/app/tasks/components/create-task-modal";
import { useQueryErrorReport } from "@/hooks/effects/use-query-error-report";

type NewTaskWizardData = Awaited<ReturnType<typeof loadNewTaskWizardOptions>>;

function toWizardOptions(data: NewTaskWizardData) {
  return {
    ...data,
    agentNameById: new Map(Object.entries(data.agentNameById)),
  };
}

interface NewTaskWizardProps {
  /** Which open this is; a new number means a fresh wizard with fresh lists. */
  instance: number;
  defaultProjectId?: string | null;
  /** Prefilled description, for a task made from somewhere else. */
  initialPrompt?: string | null;
  /** `initialPrompt` came from another site; nothing reads it before Create. */
  initialPromptImported?: boolean;
  initialAssigneeId?: string | null;
  initialCopy?: NewTaskCopyPrefill | null;
  onTaskCreated?: (taskId: string) => void;
  /** Runs when the modal closes (dismiss, load error, or success). */
  onClose?: () => void;
}

/**
 * The New Task wizard opened in place from the sidebar. Mounted already open
 * by `NewTaskWizardProvider`; loads its assignee and project lists, then
 * hands over to `CreateTaskModal`. Closing the modal reports back through
 * `onClose`, and the provider unmounts the wizard.
 */
export function NewTaskWizard({
  instance,
  defaultProjectId = null,
  initialPrompt = null,
  initialPromptImported = false,
  initialAssigneeId = null,
  initialCopy = null,
  onTaskCreated,
  onClose,
}: NewTaskWizardProps) {
  return (
    <CreateTaskModalProvider
      initialOpen
      initialProjectId={defaultProjectId}
      initialPrompt={initialPrompt}
      initialPromptImported={initialPromptImported}
      initialAssigneeId={initialAssigneeId}
      initialCopy={initialCopy}
      onTaskCreated={onTaskCreated}
      onClose={onClose}
    >
      <NewTaskWizardModal
        instance={instance}
        defaultProjectId={defaultProjectId}
      />
    </CreateTaskModalProvider>
  );
}

function NewTaskWizardModal({
  instance,
  defaultProjectId,
}: Pick<NewTaskWizardProps, "instance" | "defaultProjectId">) {
  const { handleClose } = useCreateTaskModal();
  const tTasksErrors = useTranslations("App.Tasks.Errors");
  // Keyed per open so the lists always belong to the current workspace.
  const queryKey = [
    "new-task-wizard-options",
    instance,
    defaultProjectId,
  ] as const;
  const {
    data: options,
    error,
    errorUpdateCount,
  } = useQuery({
    queryKey,
    queryFn: () => loadNewTaskWizardOptions(defaultProjectId),
    select: toWizardOptions,
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });

  useQueryErrorReport(hashKey(queryKey), error, errorUpdateCount, () => {
    toast.error(tTasksErrors("loadCreateTask"));
    handleClose();
  });

  return (
    <CreateTaskModal
      defaultProjectId={defaultProjectId}
      coworkerOptions={options?.coworkerOptions ?? []}
      projectOptions={options?.projectOptions ?? []}
      agentNameById={options?.agentNameById}
      initialDesignMdAttachment={options?.designMdAttachment ?? null}
      isLoadingOptions={options === undefined}
    />
  );
}
