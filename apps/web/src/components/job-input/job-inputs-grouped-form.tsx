"use client";

import type { InputGroupSchemaType } from "@sokosumi/masumi/schemas";
import { useTranslations } from "next-intl";
import type React from "react";
import { useCallback, useMemo, useState } from "react";

import { GroupedInputTabs } from "@/components/common/grouped-input-tabs";
import {
  defaultValues,
  type JobInputsFormSchemaType,
} from "@/lib/job-input/form";
import { cn } from "@/lib/utils";

import {
  type FormFooterProps,
  JobInputsFormBuilder,
} from "./job-inputs-form-builder";

interface JobInputsGroupedFormProps {
  groups: InputGroupSchemaType[];
  className?: string;
  activeGroupIndex: number;
  maxUnlockedGroupIndex: number;
  goToNext: () => void;
  goToGroup: (index: number) => void;
  reset: () => void;
  customOnSubmit: (values: JobInputsFormSchemaType) => void | Promise<void>;
  customRenderGroupFooter: (
    props: FormFooterProps,
    isLast: boolean,
    groupIndex: number,
  ) => React.ReactNode;
  customIsSubmitting: boolean;
  customIsActive: boolean;
}

export function JobInputsGroupedForm(props: JobInputsGroupedFormProps) {
  const groupsKey = useMemo(() => JSON.stringify(props.groups), [props.groups]);

  return <JobInputsGroupedFormContent key={groupsKey} {...props} />;
}

function JobInputsGroupedFormContent({
  groups,
  className,
  activeGroupIndex,
  maxUnlockedGroupIndex,
  goToNext,
  goToGroup,
  customOnSubmit,
  customRenderGroupFooter,
  customIsSubmitting,
  customIsActive,
}: JobInputsGroupedFormProps) {
  const t = useTranslations("Library.JobInput.Form");

  const [collectedGroupValues, setCollectedGroupValues] =
    useState<JobInputsFormSchemaType>({});

  const maxGroupIndex = Math.max(groups.length - 1, 0);
  const clampedActiveGroupIndex = Math.min(activeGroupIndex, maxGroupIndex);
  const clampedMaxUnlockedGroupIndex = Math.min(
    maxUnlockedGroupIndex,
    maxGroupIndex,
  );

  const handleGroupNext = useCallback(
    (groupValues: JobInputsFormSchemaType) => {
      setCollectedGroupValues((prev) => ({ ...prev, ...groupValues }));
      goToNext();
    },
    [goToNext],
  );

  const handleGroupSubmit = useCallback(
    (lastGroupValues: JobInputsFormSchemaType) => {
      const allValues = { ...collectedGroupValues, ...lastGroupValues };
      return customOnSubmit(allValues);
    },
    [collectedGroupValues, customOnSubmit],
  );

  const getGroupDefaultValues = useCallback(
    (groupIndex: number) => {
      const group = groups[groupIndex];
      if (!group) return {};

      const groupFieldIds = group.input_data.map((field) => field.id);

      const fromAccumulated = Object.fromEntries(
        Object.entries(collectedGroupValues).filter(([key]) =>
          groupFieldIds.includes(key),
        ),
      );

      const defaults = defaultValues(group.input_data);

      return { ...defaults, ...fromAccumulated };
    },
    [groups, collectedGroupValues],
  );

  const handleTabChange = useCallback(
    (groupId: string) => {
      const index = groups.findIndex((g) => g.id === groupId);
      if (index >= 0) {
        goToGroup(index);
      }
    },
    [groups, goToGroup],
  );

  const handleGroupValuesChange = useCallback(
    (groupValues: JobInputsFormSchemaType) => {
      setCollectedGroupValues((prev) => ({ ...prev, ...groupValues }));
    },
    [],
  );

  return (
    <GroupedInputTabs
      groups={groups}
      activeGroupIndex={clampedActiveGroupIndex}
      maxUnlockedGroupIndex={clampedMaxUnlockedGroupIndex}
      onTabChange={handleTabChange}
      className={cn("min-w-0", className)}
      renderGroup={(group, index, isLast) => (
        <JobInputsFormBuilder
          key={group.id}
          inputFields={group.input_data}
          defaultValues={getGroupDefaultValues(index)}
          onSubmit={isLast ? handleGroupSubmit : handleGroupNext}
          onValuesChange={handleGroupValuesChange}
          renderFooter={(props) =>
            customRenderGroupFooter(props, isLast, index)
          }
          disabled={customIsSubmitting}
          isActive={customIsActive && clampedActiveGroupIndex === index}
          t={t}
          preventEnterSubmit={isLast}
        />
      )}
    />
  );
}
