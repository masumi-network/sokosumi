import { NextResponse } from "next/server";
import { getTranslations } from "next-intl/server";
import type { TaskCardData } from "@/app/tasks/components/task-card";
import { mapTaskToTaskWithCoworker } from "@/app/tasks/utils/task-view-model";
import {
  coreSessionUnavailableJson,
  readRouteSession,
} from "@/lib/auth/route-session";
import { taskService } from "@/lib/services/task.service";

const NO_STORE = { "Cache-Control": "private, no-store" };

/**
 * The card a chat message shows for a Task link. Read as the viewer, so a
 * reader who cannot open the Task gets `null` and keeps the plain link. A
 * Route Handler, so a busy room's cards never queue behind server actions.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ taskId: string }> },
) {
  const session = await readRouteSession();
  if (session.status === "unavailable")
    return coreSessionUnavailableJson("Unavailable", session);
  if (session.status === "signedOut")
    return NextResponse.json({ error: "Signed out" }, { status: 401 });

  // The reader's cache keeps cards per workspace. A read started before a
  // workspace switch would answer for the new one: no card, not a wrong one.
  const workspace = new URL(request.url).searchParams.get("workspace");
  const active = session.session.session?.activeOrganizationId ?? "";
  if (workspace !== null && workspace !== active)
    return NextResponse.json(null, { headers: NO_STORE });

  const { taskId } = await params;
  const task = await taskService.getTaskById(taskId);
  // No card is an answer, not an error: a 404 would log a console error in
  // the room for every link to a Task this reader cannot open.
  if (!task) return NextResponse.json(null, { headers: NO_STORE });

  const t = await getTranslations("App.Tasks");
  const view = mapTaskToTaskWithCoworker(
    task,
    new Map(),
    new Map(),
    t("personalAssistant"),
  );
  const card: TaskCardData = {
    id: view.id,
    identifier: view.identifier,
    name: view.name,
    status: view.status,
    priority: view.priority,
    visibility: view.visibility,
    project: view.project,
    createdAt: view.createdAt,
    assignee: view.assignee,
    participants: view.participants,
    commentsCount: view.commentsCount,
    tags: view.tags,
    workspaceTags: view.workspaceTags,
    runAt: view.runAt,
    dueOn: view.dueOn,
    statusSince: view.statusSince,
    subtaskProgress: view.subtaskProgress,
    openSubtasks: view.openSubtasks,
    hasUnansweredMention: view.hasUnansweredMention,
  };
  return NextResponse.json(card, { headers: NO_STORE });
}
