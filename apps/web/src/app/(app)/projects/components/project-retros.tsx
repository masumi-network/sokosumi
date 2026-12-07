"use client";

import { getDriveSearch, TaskStatus } from "@sokosumi/core-client";
import { useQuery } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useId, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useCoreNetwork } from "@/contexts/core-network-context";
import {
  getBrowserCoreClient,
  getNetworkCoreClient,
} from "@/lib/clients/core.browser.client";
import { networkQueryKey } from "@/lib/network/network-query-key";
import { driveStoreForActiveWorkspace } from "@/lib/utils/drive-file-list.client";
import {
  isDriveFileUploadDuplicate,
  uploadDriveFile,
} from "@/lib/utils/drive-file-upload.client";
import { storeQuery } from "@/lib/utils/file-search.client";

import {
  buildRetroMarkdown,
  retroDateKey,
  retroFileName,
} from "./project-retro";

/** Retros the Overview lists, newest first. */
const RETROS_SHOWN = 5;
/** Finished and failed Tasks the dialog offers as reminders. */
const REMINDER_TASKS = 10;
/** Same-day names tried before giving up: `Retro <day> 2.md` and on. */
const MAX_NAME_ATTEMPTS = 10;

interface ProjectRetrosProps {
  projectId: string;
  projectName: string;
  organizationId: string | null;
}

function todayKey(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * The Overview's Retros section: the Project's retros, each a Document in
 * Files filed under the Project, and the dialog that writes the next one.
 */
export function ProjectRetros({
  projectId,
  projectName,
  organizationId,
}: ProjectRetrosProps) {
  const t = useTranslations("App.Projects.Detail.retro");
  const format = useFormatter();
  const router = useRouter();
  const network = useCoreNetwork();
  const formId = useId();
  const store = driveStoreForActiveWorkspace(organizationId);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [answers, setAnswers] = useState({
    wentWell: "",
    didNotGoWell: "",
    tryNext: "",
  });

  const retros = useQuery({
    queryKey: ["project-retros", organizationId, projectId],
    queryFn: async ({ signal }) => {
      const response = await getDriveSearch({
        client: getBrowserCoreClient(),
        query: {
          ...storeQuery(store),
          q: "Retro",
          projectIds: projectId,
          // A name sort is never reranked, so no model is called.
          sortBy: "name",
          sortOrder: "desc",
          limit: 20,
        },
        signal,
        throwOnError: true,
      });
      return response.data.data.items
        .flatMap((item) => {
          const dateKey = retroDateKey(item.displayName);
          return dateKey ? [{ id: item.id, dateKey }] : [];
        })
        .slice(0, RETROS_SHOWN);
    },
    staleTime: 0,
  });

  const tasks = useQuery({
    queryKey: networkQueryKey(network, [
      "project-retro-tasks",
      organizationId,
      projectId,
    ]),
    queryFn: async (context) => {
      const page = await getNetworkCoreClient(network, context).getTasks({
        scope: "workspace",
        projectId,
        status: [TaskStatus.COMPLETED, TaskStatus.FAILED],
        sort: "updatedAt",
        limit: REMINDER_TASKS,
      });
      return page.data.map((task) => ({
        id: task.id,
        name: task.name,
        failed: task.status === TaskStatus.FAILED,
      }));
    },
    enabled: open,
  });

  const hasAnswer = Object.values(answers).some((value) => value.trim());

  async function save() {
    if (!hasAnswer || saving) return;
    setSaving(true);
    const dateKey = todayKey();
    const markdown = buildRetroMarkdown({
      headings: {
        title: t("documentTitle", { project: projectName }),
        wentWell: t("wentWell"),
        didNotGoWell: t("didNotGoWell"),
        tryNext: t("tryNext"),
        tasks: t("tasksHeading"),
      },
      ...answers,
      tasks: tasks.data ?? [],
      failedLabel: t("failed"),
    });
    try {
      for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt += 1) {
        try {
          const result = await uploadDriveFile(
            new File([markdown], retroFileName(dateKey, attempt), {
              type: "text/markdown",
            }),
            { ...store, projectId },
          );
          if (!result.resourceId) throw new Error("Retro not finalized");
          // Closed before the Document opens, so it cannot be sent twice.
          setOpen(false);
          router.push(`/documents/${result.resourceId}`);
          return;
        } catch (error) {
          if (!isDriveFileUploadDuplicate(error)) throw error;
        }
      }
      throw new Error("No free retro name today");
    } catch {
      toast.error(t("saveError"));
    } finally {
      setSaving(false);
    }
  }

  const fields = [
    { key: "wentWell", label: t("wentWell"), placeholder: t("wentWellHint") },
    {
      key: "didNotGoWell",
      label: t("didNotGoWell"),
      placeholder: t("didNotGoWellHint"),
    },
    { key: "tryNext", label: t("tryNext"), placeholder: t("tryNextHint") },
  ] as const;

  return (
    <section className="space-y-2" data-testid="project-retros">
      <h2 className="text-muted-foreground text-xs font-medium">
        {t("title")}
      </h2>
      {retros.data && retros.data.length > 0 ? (
        <ul className="space-y-1">
          {retros.data.map((retro) => (
            <li key={retro.id}>
              <Link
                href={`/documents/${retro.id}`}
                className="hover:bg-muted -mx-2 flex min-h-10 items-center gap-2 rounded-md px-2 text-sm"
              >
                <FileText
                  className="text-muted-foreground size-4 shrink-0"
                  aria-hidden
                />
                {t("retroOn", {
                  date: format.dateTime(new Date(`${retro.dateKey}T00:00:00`), {
                    dateStyle: "medium",
                  }),
                })}
              </Link>
            </li>
          ))}
        </ul>
      ) : retros.isSuccess ? (
        <p className="text-muted-foreground text-sm">{t("empty")}</p>
      ) : null}
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        {t("write")}
      </Button>

      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!saving) setOpen(next);
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto overscroll-contain">
          <DialogHeader>
            <DialogTitle>
              {t("dialogTitle", { project: projectName })}
            </DialogTitle>
            <DialogDescription>{t("dialogDescription")}</DialogDescription>
          </DialogHeader>
          {tasks.data && tasks.data.length > 0 ? (
            <div className="bg-muted space-y-1 rounded-md p-3">
              <p className="text-muted-foreground text-xs font-medium">
                {t("tasksHeading")}
              </p>
              <ul className="text-sm">
                {tasks.data.map((task) => (
                  <li key={task.id} className="truncate">
                    {task.name}
                    {task.failed ? (
                      <span className="text-muted-foreground">
                        {" "}
                        ({t("failed")})
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <form
            id={formId}
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            {fields.map((field) => (
              <div key={field.key} className="space-y-2">
                <Label htmlFor={`${formId}-${field.key}`}>{field.label}</Label>
                <Textarea
                  id={`${formId}-${field.key}`}
                  value={answers[field.key]}
                  placeholder={field.placeholder}
                  disabled={saving}
                  onChange={(event) =>
                    setAnswers((current) => ({
                      ...current,
                      [field.key]: event.target.value,
                    }))
                  }
                />
              </div>
            ))}
          </form>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => setOpen(false)}
            >
              {t("cancel")}
            </Button>
            <Button
              type="submit"
              form={formId}
              disabled={!hasAnswer}
              loading={saving}
            >
              {t("save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
