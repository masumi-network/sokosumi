"use client";

import { useQueryClient } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useTransition } from "react";
import { toast } from "sonner";

import {
  scheduleResultsFileName,
  scheduleResultsMarkdown,
} from "@/app/schedules/utils/schedule-results-document";
import { taskSchedulePath } from "@/app/tasks/utils/task-schedule-view";
import { Button } from "@/components/ui/button";
import { loadScheduleResults } from "@/lib/actions/task-schedule/results-action";
import { driveStoreForActiveWorkspace } from "@/lib/utils/drive-file-list.client";
import {
  isDriveFileUploadDuplicate,
  uploadDriveFile,
} from "@/lib/utils/drive-file-upload.client";
import { invalidateDrive } from "@/queries/drive";

/** Tries with a numbered name when the first is taken, as Files has no overwrite. */
const MAX_NAME_ATTEMPTS = 5;

function localDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Saves every finished run's result of a Schedule, newest first, as one
 * Markdown Document in Files, then opens it. Saving again later makes a fresh
 * dated copy, so the Document is always complete when made.
 */
export function ScheduleResultsDocumentButton({
  scheduleId,
  scheduleName,
  activeOrganizationId,
}: {
  scheduleId: string;
  scheduleName: string;
  activeOrganizationId: string | null;
}) {
  const t = useTranslations("App.Tasks.Schedules.Detail");
  const format = useFormatter();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [isSaving, startTransition] = useTransition();

  async function save() {
    const loaded = await loadScheduleResults({ scheduleId });
    if (!loaded.ok) throw new Error("Could not load the results");
    if (loaded.value.length === 0) {
      toast.info(t("resultsNone"));
      return;
    }
    const origin = window.location.origin;
    const markdown = scheduleResultsMarkdown({
      scheduleUrl: `${origin}${taskSchedulePath(scheduleId)}`,
      labels: {
        openSchedule: t("resultsOpenSchedule"),
        openTask: t("resultsOpenTask"),
      },
      formatDay: (iso) =>
        format.dateTime(new Date(iso), { dateStyle: "medium" }),
      runs: loaded.value.map(({ taskPath, ...run }) => ({
        ...run,
        taskUrl: `${origin}${taskPath}`,
      })),
    });
    const store = driveStoreForActiveWorkspace(activeOrganizationId);
    const title = t("resultsDocumentTitle", {
      name: scheduleName,
      day: localDay(new Date()),
    });
    for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt++) {
      try {
        const result = await uploadDriveFile(
          new File([markdown], scheduleResultsFileName(title, attempt), {
            type: "text/markdown",
          }),
          store,
        );
        void invalidateDrive(queryClient, store);
        if (result.resourceId) {
          router.push(`/documents/${result.resourceId}`);
        } else {
          // The bytes are stored, so a retry would only make a second copy.
          toast.error(t("resultsNotOpened"), {
            action: {
              label: t("openFiles"),
              onClick: () => router.push("/drive?view=workspace"),
            },
          });
        }
        return;
      } catch (error) {
        if (!isDriveFileUploadDuplicate(error)) throw error;
      }
    }
    throw new Error("No free name for the results Document");
  }

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      loading={isSaving}
      onClick={() =>
        startTransition(async () => {
          try {
            await save();
          } catch {
            toast.error(t("resultsFailed"));
          }
        })
      }
    >
      <FileText aria-hidden className="size-4" />
      {t("saveResults")}
    </Button>
  );
}
