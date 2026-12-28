"use client";

import { TaskPriority, TaskStatus } from "@sokosumi/core-client";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { useTranslations } from "next-intl";
import { useCallback } from "react";
import { toast } from "sonner";
import {
  isOtherHumanAssignee,
  resolveTaskAssigneeFields,
} from "@/app/tasks/utils/coworker-options";
import { getPendingTaskName } from "@/app/tasks/utils/pending-created-task";
import { isAgentAssigneeFields } from "@/app/tasks/utils/task-form-status";
import { taskHref } from "@/app/tasks/utils/task-href";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { withBoardPreview } from "@/hooks/effects/use-pending-created-tasks";
import { updateTask } from "@/lib/actions/task/action";
import { toTaskContextSelectionInput } from "./task-context-attachments";

import type { TaskBudgetState } from "./use-task-budget-state";
import type { useTaskFormModel } from "./use-task-form-model";
export function useTaskFormSubmission(
  model: ReturnType<typeof useTaskFormModel>,
  taskBudget?: TaskBudgetState,
) {
  const {
    mode,
    labels,
    coworkerOptions,
    taskId,
    initialValues,
    onSuccess,
    onCreated,
    onCreateTask,
    router,
    session,
    canCreatePrivateTask,
    tRunAt,
    tNewTask,
    hasProjectSelection,
    shouldShowProjectSelect,
    copyOfTaskId,
    isCopy,
    workspaceSelection,
    name,
    isPrivate,
    projectId,
    setIsProjectMissing,
    contextSelection,
    description,
    knownSokoBotId,
    assigneeId,
    coworkerTouched,
    initialRunAt,
    runAt,
    status,
    openedStatus,
    statusPicked,
    setIsSubmitting,
    setSubmittedTagReceipt,
    setCreatedTask,
    runAtLabel,
    isSaveDisabled,
    canUseSubmitShortcut,
    draftTags,
    priority,
    dueOn,
    createMore,
    onCreateMore,
  } = model;
  const {
    workspaceTagIds,
    dismissedWorkspaceTagIds,
    dismissedTopicIds,
    expectedWorkspaceTagIds,
    reportConflict,
  } = workspaceSelection;
  const tTasks = useTranslations("App.Tasks");
  const handleSave = useCallback(async () => {
    if (isSaveDisabled) return;
    if (
      shouldShowProjectSelect &&
      projectId === undefined &&
      labels.projectRequired
    ) {
      setIsProjectMissing(true);
      return;
    }
    // Edit sends the Run at only when it changed. A time that passed while
    // the form sat open would be refused by Core, so say so before sending.
    const sendsRunAt =
      runAt !== null && (mode === "create" || runAt !== initialRunAt);
    if (sendsRunAt && new Date(runAt) <= new Date()) {
      toast.error(tRunAt("notInFuture"));
      return;
    }
    const tagSuggestionReceipt = draftTags.tagSuggestionReceipt;
    setSubmittedTagReceipt(tagSuggestionReceipt);
    setIsSubmitting(true);
    // Set while a create is out: its failure names the Task that is not made.
    let createFailedMessage: string | null = null;
    try {
      const trimmedDescription = description.trim();
      const trimmedName = name.trim();
      const context = toTaskContextSelectionInput(contextSelection);
      const assigneeFields = resolveTaskAssigneeFields(
        assigneeId,
        coworkerOptions,
        knownSokoBotId,
        initialValues?.assigneeUserId,
      );
      if (
        mode === "create" &&
        (status === TaskStatus.DRAFT ||
          status === TaskStatus.READY ||
          status === TaskStatus.QUEUED)
      ) {
        const createTaskHandler = withBoardPreview(onCreateTask);
        const isOtherHuman = isOtherHumanAssignee(
          assigneeFields.assigneeUserId,
          session?.user.id,
        );
        // A copy never turns public on its own: with another person assigned
        // it still asks for Private, and Core refuses instead of publishing.
        const sendsPrivate =
          canCreatePrivateTask && isPrivate && (!isOtherHuman || isCopy);
        createFailedMessage = tNewTask("createError", {
          name:
            getPendingTaskName({
              name: trimmedName,
              description: trimmedDescription,
            }) ?? labels.untitledTask,
        });
        const result = await createTaskHandler({
          ...(workspaceTagIds ? { workspaceTagIds } : {}),
          ...(dismissedWorkspaceTagIds ? { dismissedWorkspaceTagIds } : {}),
          ...(dismissedTopicIds ? { dismissedTopicIds } : {}),
          ...(tagSuggestionReceipt ? { tagSuggestionReceipt } : {}),
          ...(copyOfTaskId ? { copyOfTaskId } : {}),
          ...(trimmedName ? { name: trimmedName } : {}),
          description: trimmedDescription || trimmedName,
          ...assigneeFields,
          ...(sendsPrivate
            ? {
                visibility: "PRIVATE" as const,
                ...(isOtherHuman ? {} : { assigneeUserId: null }),
              }
            : {}),
          context,
          ...(hasProjectSelection ? { projectId } : {}),
          status,
          ...(runAt ? { runAt } : {}),
          ...(priority !== TaskPriority.NONE ? { priority } : {}),
          ...(dueOn ? { dueOn } : {}),
          ...(taskBudget ? taskBudget.resolveSubmitFields() : {}),
        });
        if (!result.ok) {
          toast.error(createFailedMessage);
          return;
        }
        createFailedMessage = null;
        const createdTask = result.value;
        const createdHref = taskHref({
          id: createdTask.taskId,
          identifier: createdTask.identifier,
          name: createdTask.name.trim() || labels.untitledTask,
        });
        // Confirm success in place and let the user choose when to navigate;
        // the redirect target is prefetched so it lands fast.
        onCreated?.(createdTask.taskId);
        if (createMore) {
          toast.success(labels.taskCreated ?? createdTask.name, {
            description: createdTask.name.trim() || labels.untitledTask,
            action: labels.goToTask
              ? {
                  label: labels.goToTask,
                  onClick: () => router.push(createdHref),
                }
              : undefined,
          });
          onCreateMore();
          return;
        }
        router.prefetch(createdHref);
        setCreatedTask({
          id: createdTask.taskId,
          identifier: createdTask.identifier,
          name: createdTask.name.trim() || labels.untitledTask,
          status,
          statusLabel:
            status === TaskStatus.QUEUED
              ? labels.statusQueued
              : status === TaskStatus.DRAFT
                ? labels.statusDraft
                : labels.statusReady,
          scheduleLabel: runAtLabel ?? undefined,
        });
        return;
      }

      if (!taskId) {
        throw new Error("Task ID is required");
      }

      const runAtWrite =
        runAt !== initialRunAt &&
        (runAt !== null ||
          status === TaskStatus.DRAFT ||
          !isAgentAssigneeFields(assigneeFields));
      // An untouched status is the one the form opened with. Sending it would
      // undo a status change made elsewhere while the form sat open.
      const sendsStatus =
        statusPicked ||
        status !== openedStatus ||
        runAtWrite ||
        coworkerTouched;
      const result = await updateTask({
        taskId,
        ...(workspaceTagIds
          ? { workspaceTagIds, expectedWorkspaceTagIds }
          : {}),
        ...(dismissedWorkspaceTagIds ? { dismissedWorkspaceTagIds } : {}),
        ...(dismissedTopicIds ? { dismissedTopicIds } : {}),
        name: trimmedName,
        description: trimmedDescription,
        ...assigneeFields,
        ...(hasProjectSelection ? { projectId } : {}),
        context,
        ...(sendsStatus ? { desiredStatus: status, openedStatus } : {}),
        ...(runAtWrite ? { runAt } : {}),
      });
      if (!result.ok) {
        if (
          result.error.kind === CORE_API_ERROR_KINDS.TASK_WORKSPACE_TAGS_CHANGED
        ) {
          reportConflict();
          return;
        }
        if (result.error.kind !== CORE_API_ERROR_KINDS.TASK_STATUS_CONFLICT) {
          toast.error(labels.saveError);
          return;
        }
        // Everything else is saved: leave as after a save, to the fresh Task.
        toast.error(tTasks("Errors.savedStatusChanged"));
        router.refresh();
      }
      if (onSuccess) {
        onSuccess({ id: taskId, identifier: null, name: trimmedName });
        return;
      }
      router.push(`/tasks/${taskId}`);
    } catch (error) {
      console.error("Failed to save task", error);
      toast.error(createFailedMessage ?? labels.saveError);
    } finally {
      setIsSubmitting(false);
    }
  }, [
    draftTags.tagSuggestionReceipt,
    expectedWorkspaceTagIds,
    reportConflict,
    dismissedWorkspaceTagIds,
    dismissedTopicIds,
    workspaceTagIds,
    copyOfTaskId,
    isCopy,
    description,
    isSaveDisabled,
    mode,
    name,
    priority,
    dueOn,
    taskBudget,
    createMore,
    onCreateMore,
    labels.taskCreated,
    labels.goToTask,
    assigneeId,
    coworkerOptions,
    knownSokoBotId,
    initialValues?.assigneeUserId,
    openedStatus,
    statusPicked,
    coworkerTouched,
    projectId,
    hasProjectSelection,
    shouldShowProjectSelect,
    router,
    status,
    taskId,
    onSuccess,
    onCreated,
    onCreateTask,
    runAt,
    initialRunAt,
    runAtLabel,
    contextSelection,
    canCreatePrivateTask,
    isPrivate,
    session?.user.id,
    labels.projectRequired,
    labels.statusDraft,
    labels.statusQueued,
    labels.statusReady,
    labels.saveError,
    tTasks,
    labels.untitledTask,
    setCreatedTask,
    setIsProjectMissing,
    setIsSubmitting,
    setSubmittedTagReceipt,
    tNewTask,
    tRunAt,
  ]);

  useEventListener("window", "keydown", (event) => {
    if (event.defaultPrevented) return;
    if (
      (event.metaKey || event.ctrlKey) &&
      event.key === "Enter" &&
      canUseSubmitShortcut
    ) {
      event.preventDefault();
      void handleSave();
    }
  });

  return handleSave;
}
