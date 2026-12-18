"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import type { Job } from "@sokosumi/core-client";
import { QueryClientContext } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useContext, useState } from "react";
import { type UseFormReturn, useForm } from "react-hook-form";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { useCoreNetwork } from "@/contexts/core-network-context";
import { useFocusFormFieldOnMount } from "@/hooks/effects/use-focus-form-field-on-mount";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import { JobErrorCode } from "@/lib/actions/errors/error-codes/job";
import { updateJobName } from "@/lib/actions/job/action";
import { PREPROD } from "@/lib/network/network-choice";
import {
  type JobDetailsNameFormSchemaType,
  jobDetailsNameFormSchema,
} from "@/lib/schemas/job";
import { getJobQueryKey } from "@/queries/jobs";

export interface UseJobDetailsNameControllerResult {
  editing: boolean;
  form: UseFormReturn<JobDetailsNameFormSchemaType>;
  startEditing: () => void;
  cancelEditing: () => void;
  submit: (data: JobDetailsNameFormSchemaType) => Promise<void>;
}

interface JobDetailsNameProps {
  editing: boolean;
  name: string | null;
  form: UseFormReturn<JobDetailsNameFormSchemaType>;
  handleSubmit: (data: JobDetailsNameFormSchemaType) => Promise<void>;
  handleCancel: () => void;
}

export function useJobDetailsNameController(
  job: Job,
): UseJobDetailsNameControllerResult {
  const t = useTranslations("Components.Jobs.JobDetails.Header.JobName");
  const network = useCoreNetwork();
  const router = useRouter();
  // The public share page renders this view with no query provider.
  const queryClient = useContext(QueryClientContext);
  const [editing, setEditing] = useState(false);
  const form = useForm<JobDetailsNameFormSchemaType>({
    resolver: zodResolver(
      jobDetailsNameFormSchema(
        useTranslations("Components.Jobs.JobDetails.Header.JobName.Schema"),
      ),
    ),
    defaultValues: {
      name: job.name ?? "",
    },
  });

  const startEditing = () => {
    form.reset({ name: job.name ?? "" });
    setEditing(true);
  };

  const cancelEditing = () => {
    setEditing(false);
    form.reset({ name: job.name ?? "" });
  };

  const submit = async (data: JobDetailsNameFormSchemaType) => {
    let result: Awaited<ReturnType<typeof updateJobName>>;
    try {
      result = await updateJobName({ jobId: job.id, data });
    } catch {
      toast.error(t("error"));
      return;
    }

    if (result.ok) {
      // The page reads the job from this query, and a refresh does not
      // replace its data. Without this write the old name stays on screen.
      const queryKey = getJobQueryKey(job.id, network);
      if (
        network !== PREPROD ||
        queryClient?.getQueryState(queryKey)?.status === "success"
      ) {
        queryClient?.setQueryData<Job>(queryKey, (current) =>
          current
            ? { ...current, name: data.name === "" ? null : data.name }
            : current,
        );
      }
      setEditing(false);
      toast.success(t("success"));
      router.refresh();
      return;
    }

    switch (result.error.code) {
      case CommonErrorCode.UNAUTHENTICATED:
        toast.error(t("Errors.unauthenticated"), {
          action: {
            label: t("Errors.unauthenticatedAction"),
            onClick: () => {
              router.push(`/signin`);
            },
          },
        });
        break;
      case JobErrorCode.JOB_NOT_FOUND:
        toast.error(t("Errors.jobNotFound"));
        break;
      case CommonErrorCode.UNAUTHORIZED:
        toast.error(t("Errors.unauthorized"));
        break;
      default:
        toast.error(t("error"));
        break;
    }
  };

  return {
    editing,
    form,
    startEditing,
    cancelEditing,
    submit,
  };
}

function JobDetailsNameEditForm({
  form,
  handleSubmit,
  handleCancel,
}: Pick<JobDetailsNameProps, "form" | "handleSubmit" | "handleCancel">) {
  const t = useTranslations("Components.Jobs.JobDetails.Header.JobName");
  const { isSubmitting } = form.formState;

  useFocusFormFieldOnMount(form, "name");

  return (
    <Form {...form}>
      <form
        onSubmit={form.handleSubmit(handleSubmit)}
        className="flex w-full items-start gap-2"
      >
        <FormField
          key="name"
          control={form.control}
          name="name"
          render={({ field }) => (
            <FormItem className="flex-1">
              <FormControl>
                <Input
                  placeholder={t("Form.Name.placeholder")}
                  type="text"
                  {...field}
                  value={field.value ?? ""}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <Button size="sm" type="submit" loading={isSubmitting}>
          {t("save")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          type="reset"
          disabled={isSubmitting}
          onClick={handleCancel}
        >
          {t("cancel")}
        </Button>
      </form>
    </Form>
  );
}

export default function JobDetailsName({
  editing,
  name,
  form,
  handleSubmit,
  handleCancel,
}: JobDetailsNameProps) {
  const t = useTranslations("Components.Jobs.JobDetails.Header.JobName");

  if (editing) {
    return (
      <JobDetailsNameEditForm
        form={form}
        handleSubmit={handleSubmit}
        handleCancel={handleCancel}
      />
    );
  }

  return (
    <p className="min-w-0 flex-1 text-xl leading-tight font-semibold tracking-tight wrap-break-word">
      {name ?? t("noName")}
    </p>
  );
}
