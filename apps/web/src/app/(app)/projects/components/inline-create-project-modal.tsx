"use client";

import type { Project } from "@sokosumi/core-client";

import {
  CreateProjectWizard,
  type ProjectCreationSource,
} from "./create-project-wizard";

interface InlineCreateProjectModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialName?: string;
  suggestedWebsite?: string;
  suggestedName?: string;
  onCreated: (result: {
    projectId: string;
    name: string;
    project?: Project;
  }) => void;
  onCloseAutoFocus?: (event: Event) => void;
  /** Where the project was made, for the "Project created" event. */
  creationSource?: ProjectCreationSource;
}

export function InlineCreateProjectModal({
  open,
  onOpenChange,
  initialName = "",
  suggestedWebsite,
  suggestedName,
  onCreated,
  onCloseAutoFocus,
  creationSource = "task_form",
}: InlineCreateProjectModalProps) {
  function handleSuccess(projectId: string, name: string, project?: Project) {
    onCreated({ projectId, name, project });
    onOpenChange(false);
  }

  if (!open) {
    return null;
  }

  return (
    <CreateProjectWizard
      key={initialName}
      open={open}
      onOpenChange={onOpenChange}
      initialName={initialName}
      suggestedWebsite={suggestedWebsite}
      suggestedName={suggestedName}
      creationSource={creationSource}
      onSuccess={handleSuccess}
      onCloseAutoFocus={onCloseAutoFocus}
    />
  );
}
