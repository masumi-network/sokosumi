"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import type { InputFieldSchemaType } from "@sokosumi/masumi/schemas";
import type React from "react";
import { useMemo, useRef } from "react";
import { type SubmitHandler, useForm } from "react-hook-form";

import { Form } from "@/components/ui/form";
import { useJobInputsFormValuesWatch } from "@/hooks/effects/use-job-inputs-form-values-watch";
import usePreventEnterSubmit from "@/hooks/effects/use-prevent-enter-submit";
import {
  defaultValues as getDefaultValues,
  type JobInputsFormSchemaType,
  jobInputsFormSchema,
} from "@/lib/job-input/form";
import type { JobInputFormIntlPath } from "@/lib/job-input/type";
import { cn } from "@/lib/utils";

import JobInput from "./job-input";

export interface FormFooterProps {
  isSubmitting: boolean;
  isValid: boolean;
  reset: () => void;
}

export interface JobInputsFormBuilderProps {
  inputFields: InputFieldSchemaType[];
  defaultValues?: JobInputsFormSchemaType;
  onSubmit: SubmitHandler<JobInputsFormSchemaType>;
  renderFooter: (props: FormFooterProps) => React.ReactNode;
  className?: string;
  disabled?: boolean;
  isActive?: boolean;
  t?: IntlTranslation<JobInputFormIntlPath>;
  preventEnterSubmit?: boolean;
  /** Live draft merge for multi-group flows (tab navigation without Next). */
  onValuesChange?: (values: JobInputsFormSchemaType) => void;
}

export function JobInputsFormBuilder(props: JobInputsFormBuilderProps) {
  const schemaKey = useMemo(
    () => JSON.stringify(props.inputFields),
    [props.inputFields],
  );

  return <JobInputsFormBuilderContent key={schemaKey} {...props} />;
}

function JobInputsFormBuilderContent({
  inputFields,
  defaultValues,
  onSubmit,
  renderFooter,
  className,
  disabled = false,
  isActive = true,
  t,
  preventEnterSubmit = false,
  onValuesChange,
}: JobInputsFormBuilderProps) {
  const form = useForm<JobInputsFormSchemaType>({
    resolver: zodResolver(jobInputsFormSchema(inputFields, t)),
    defaultValues: defaultValues ?? getDefaultValues(inputFields),
    mode: "onChange",
  });

  useJobInputsFormValuesWatch(form, onValuesChange);

  const normalFormRef = useRef<HTMLFormElement | null>(null);
  const {
    formRef: preventEnterFormRef,
    handleSubmit: enterPreventedHandleSubmit,
  } = usePreventEnterSubmit(form, onSubmit, isActive && preventEnterSubmit);

  const formRef = preventEnterSubmit ? preventEnterFormRef : normalFormRef;
  const handleSubmit = preventEnterSubmit
    ? enterPreventedHandleSubmit
    : form.handleSubmit(onSubmit);

  const { isSubmitting, isValid } = form.formState;
  const isDisabled = disabled || isSubmitting;

  return (
    <Form {...form}>
      <form
        ref={formRef}
        onSubmit={(event) => {
          handleSubmit(event).catch((error: unknown) => {
            console.error("Job input submission failed:", error);
          });
        }}
        className={cn("flex flex-1 flex-col gap-6", className)}
      >
        <fieldset disabled={isDisabled} className="flex flex-1 flex-col">
          <div className="flex-1 space-y-6">
            {inputFields.map((jobInputSchema) => (
              <JobInput
                key={jobInputSchema.id}
                form={form}
                jobInputSchema={jobInputSchema}
                disabled={disabled}
              />
            ))}
          </div>
        </fieldset>
        {renderFooter({
          isSubmitting,
          isValid,
          reset: form.reset,
        })}
      </form>
    </Form>
  );
}
