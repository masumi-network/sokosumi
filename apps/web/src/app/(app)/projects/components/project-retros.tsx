"use client";

import { getDriveSearch, TaskStatus } from "@sokosumi/core-client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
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
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useCoreNetwork } from "@/contexts/core-network-context";
import {
  getBrowserCoreClient,
  getNetworkCoreClient,
} from "@/lib/clients/core.browser.client";
import { networkQueryKey } from "@/lib/network/network-query-key";
import {
  type DriveWorkspaceStore,
  driveStoreForActiveWorkspace,
} from "@/lib/utils/drive-file-list.client";
import {
  finalizeDriveUpload,
  isDriveFileUploadDuplicate,
  uploadDriveFile,
} from "@/lib/utils/drive-file-upload.client";
import { storeQuery } from "@/lib/utils/file-search.client";
import {
  driveQueryKeys,
  invalidateDrive,
  splitDriveQueryKey,
} from "@/queries/drive";
import { useScopedQuery } from "@/queries/scoped-queries";

import {
  buildRetroMarkdown,
  retroDateKey,
  retroFileName,
  retroTitle,
} from "./project-retro";

/** Retros the Overview lists, newest first. */
const RETROS_SHOWN = 5;
/** Finished and failed Tasks the dialog offers as reminders. */
const REMINDER_TASKS = 10;
/** Same-day names tried before giving up: `Retro <day> - <Project> (2).md` and on. */
const MAX_NAME_ATTEMPTS = 10;
/** Core's largest search page. */
const SEARCH_PAGE_SIZE = 20;
/** Hard stop so a bad cursor cannot loop forever, as `listDriveItems` does. */
const MAX_SEARCH_PAGES = 50;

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
 * The Project's retros, newest first, at most {@link RETROS_SHOWN}. Other
 * files that mention a retro share the search pages, so it reads on until
 * there are enough or nothing is left; `complete` is false when Core cut the
 * window short, so the Overview never claims there is none.
 */
async function fetchProjectRetros(
  store: DriveWorkspaceStore,
  projectId: string,
  signal: AbortSignal,
) {
  const found: {
    id: string;
    title: string;
    dateKey: string;
    updatedAt: number;
  }[] = [];
  let cursor: string | undefined;
  let complete = false;
  for (let page = 0; page < MAX_SEARCH_PAGES; page += 1) {
    const response = await getDriveSearch({
      client: getBrowserCoreClient(),
      query: {
        ...storeQuery(store),
        q: "Retro",
        projectIds: projectId,
        // A name sort is never reranked, so no model is called.
        sortBy: "name",
        sortOrder: "desc",
        limit: SEARCH_PAGE_SIZE,
        ...(cursor ? { cursor } : {}),
      },
      signal,
      throwOnError: true,
    });
    const { items, search } = response.data.data;
    for (const item of items) {
      const dateKey = retroDateKey(item.displayName);
      if (dateKey) {
        found.push({
          id: item.id,
          title: retroTitle(item.displayName),
          dateKey,
          updatedAt: new Date(item.updatedAt).getTime(),
        });
      }
    }
    cursor = search.nextCursor ?? undefined;
    // Other files that mention a retro share the pages, so read on until
    // there are enough retros or nothing is left. A window Core cut short
    // or a catalog still filling may hold a retro the pages never reach.
    if (found.length >= RETROS_SHOWN) {
      complete = true;
      break;
    }
    if (!cursor) {
      complete = !search.truncated && !search.catalogIncomplete;
      break;
    }
  }
  // Newest day first; within a day, the name sort would put the first
  // retro above the second, so the most recently saved one leads.
  found.sort(
    (a, b) => b.dateKey.localeCompare(a.dateKey) || b.updatedAt - a.updatedAt,
  );
  return { items: found.slice(0, RETROS_SHOWN), complete };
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
  const router = useRouter();
  const queryClient = useQueryClient();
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
  // A retro whose bytes landed but whose finalize failed: the next Save
  // finalizes that same file instead of uploading a numbered copy, and the
  // answers stay locked so the Document it opens says what they say.
  const [landedPathname, setLandedPathname] = useState<string | null>(null);

  const retros = useScopedQuery({
    ...splitDriveQueryKey(driveQueryKeys.projectRetros(store, projectId)),
    queryFn: ({ signal }) => fetchProjectRetros(store, projectId, signal),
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

  async function uploadRetro(markdown: string, dateKey: string) {
    for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt += 1) {
      try {
        const result = await uploadDriveFile(
          new File(
            [markdown],
            retroFileName(dateKey, projectName, projectId, attempt),
            {
              type: "text/markdown",
            },
          ),
          { ...store, projectId },
        );
        return result;
      } catch (error) {
        if (!isDriveFileUploadDuplicate(error)) throw error;
      }
    }
    throw new Error("No free retro name today");
  }

  async function save() {
    if (!hasAnswer || saving) return;
    setSaving(true);
    const dateKey = todayKey();
    const markdown = buildRetroMarkdown({
      headings: {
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
      let resourceId: string | undefined;
      if (landedPathname) {
        resourceId = await finalizeDriveUpload(landedPathname, {
          ...store,
          projectId,
        });
      } else {
        const result = await uploadRetro(markdown, dateKey);
        resourceId = result.resourceId;
        if (!resourceId) setLandedPathname(result.pathname);
      }
      if (!resourceId) throw new Error("Retro not finalized");
      setLandedPathname(null);
      void invalidateDrive(queryClient, store);
      // Closed before the Document opens, so it cannot be sent twice.
      setOpen(false);
      router.push(`/documents/${resourceId}`);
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
      {retros.data && retros.data.items.length > 0 ? (
        <ul className="space-y-1">
          {retros.data.items.map((retro) => (
            <li key={retro.id}>
              <Link
                href={`/documents/${retro.id}`}
                className="hover:bg-muted -mx-2 flex min-h-10 items-center gap-2 rounded-md px-2 text-sm"
              >
                <FileText
                  className="text-muted-foreground size-4 shrink-0"
                  aria-hidden
                />
                {/* The Document's own title, so the row and the page agree. */}
                {retro.title}
              </Link>
            </li>
          ))}
        </ul>
      ) : retros.data?.complete ? (
        <p className="text-muted-foreground text-sm">{t("empty")}</p>
      ) : retros.isError ? (
        <p role="alert" className="text-muted-foreground text-sm">
          {t("loadError")}
        </p>
      ) : null}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!saving) setOpen(next);
        }}
      >
        <DialogTrigger asChild>
          <Button variant="outline" size="sm">
            {t("write")}
          </Button>
        </DialogTrigger>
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
                  readOnly={landedPathname !== null}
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
          {landedPathname ? (
            <p role="status" className="text-muted-foreground text-sm">
              {t("landedNote")}
            </p>
          ) : null}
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
              variant="primary"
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
