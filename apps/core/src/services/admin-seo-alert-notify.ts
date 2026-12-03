import type { z } from "@hono/zod-openapi";
import { NotificationKind } from "@sokosumi/database";
import { hasAdminRole, SEO_ADMIN_CRITICAL_MESSAGE_KEY } from "@sokosumi/utils";
import {
  type CreateNotificationInput,
  createNotification,
} from "@/helpers/notifications";
import prisma from "@/lib/db/prisma";
import { isActiveUser } from "@/middleware/auth-active-user";
import {
  type adminSeoAlerts,
  SEO_ALERTS_PAGE_SIZE,
} from "@/schemas/admin-seo-alerts.schema";

import { listAdminSeoAlerts } from "./admin-seo-alerts";

/** The shortest period the list accepts (7, 30, 90, all). An open alert is in it at any age. */
const ADMIN_SEO_ALERT_PERIOD = "7";

type AdminSeoAlert = z.output<typeof adminSeoAlerts>["items"][number];

/**
 * One notification for each critical alert and platform admin that has none yet. The alert's Task keys it, so the
 * same failed Run notifies once however often the sync reads it; a run without a Task is keyed by its run id.
 */
export function adminSeoAlertNotifications(
  alerts: Pick<AdminSeoAlert, "id" | "taskId" | "severity">[],
  users: {
    id: string;
    role: string | null;
    banned?: boolean | null;
    banExpires?: Date | null;
  }[],
  sent: { userId: string; referenceId: string }[],
  now = new Date(),
): CreateNotificationInput[] {
  const done = new Set(sent.map((row) => `${row.userId}|${row.referenceId}`));
  const references = new Set(
    alerts
      .filter((alert) => alert.severity === "critical")
      .map((alert) => alert.taskId ?? alert.id),
  );
  return users
    .filter((user) => hasAdminRole(user.role) && isActiveUser(user, now))
    .flatMap((user) =>
      [...references]
        .filter((referenceId) => !done.has(`${user.id}|${referenceId}`))
        .map((referenceId) => ({
          userId: user.id,
          kind: NotificationKind.SYSTEM,
          referenceId,
          eventId: referenceId,
          messageKey: SEO_ADMIN_CRITICAL_MESSAGE_KEY,
          messageParams: {},
        })),
    );
}

/** A full page of critical alerts is followed by the next page, up to this many pages for each run. */
export const ADMIN_SEO_ALERT_MAX_PAGES = 8;
/** An alert whose `at` is older than this does not notify: it bounds the first run after a deploy. */
export const ADMIN_SEO_ALERT_NOTIFY_HOURS = 24;
const HOUR_MS = 3_600_000;

type AdminSeoAlertRun = Pick<
  AdminSeoAlert["runs"][number],
  "id" | "taskId" | "severity" | "at"
>;
type AdminSeoAlertPage = {
  critical: number;
  items: (Pick<AdminSeoAlert, "severity" | "at"> & {
    runs: AdminSeoAlertRun[];
  })[];
};

/**
 * The critical runs of the last `ADMIN_SEO_ALERT_NOTIFY_HOURS`. The list is sorted critical first, then by the
 * newest critical run, so the read stops at the first page that is short or ends with an alert that has no new
 * critical run. A run's `at` is the newest change of the Run (analysis row, price marker, last Task status event):
 * it is not the time the run became critical. An alert groups the runs of one audit: each new critical run notifies on its
 * own Task, so a newer run does not hide an older one. `read` counts the alerts with a new critical run. `capped`
 * says the page limit cut the read; `old` counts the critical alerts with no new critical run. `shouldContinue` is the sync deadline: after it no further page is read, and the
 * next run reads on.
 */
export async function readAdminSeoAlerts(
  readPage: (page: number) => Promise<AdminSeoAlertPage>,
  now: Date,
  shouldContinue: () => boolean = () => true,
) {
  const since = now.getTime() - ADMIN_SEO_ALERT_NOTIFY_HOURS * HOUR_MS;
  const isNew = (run: AdminSeoAlertRun) =>
    run.severity === "critical" && Date.parse(run.at) >= since;
  const alerts: AdminSeoAlertRun[] = [];
  let read = 0;
  for (let page = 1; ; page++) {
    const { critical, items } = await readPage(page);
    for (const item of items) {
      const runs = item.runs.filter(isNew);
      alerts.push(...runs);
      if (runs.length) read++;
    }
    const last = items.at(-1);
    if (items.length < SEO_ALERTS_PAGE_SIZE || !last?.runs.some(isNew))
      return { critical, read, alerts, capped: false, old: critical - read };
    if (page === ADMIN_SEO_ALERT_MAX_PAGES || !shouldContinue())
      return { critical, read, alerts, capped: critical > read, old: 0 };
  }
}

/**
 * Tells every platform admin about a new critical SEO alert, in the app. `critical` is the count of the whole
 * list, `read` the alerts with a new critical run and `runs` their new critical runs. With `capped`,
 * `critical - read` alerts were not read.
 */
export async function notifyAdminSeoAlerts(
  shouldContinue: () => boolean = () => true,
  now = new Date(),
) {
  const { critical, read, alerts, capped, old } = await readAdminSeoAlerts(
    (page) => listAdminSeoAlerts({ period: ADMIN_SEO_ALERT_PERIOD, page }),
    now,
    shouldContinue,
  );
  const counts = { critical, read, runs: alerts.length, old, capped };
  if (!alerts.length || !shouldContinue()) return { ...counts, sent: 0 };
  const users = await prisma.user.findMany({
    // The role is a comma-separated list: this narrows the read, hasAdminRole and isActiveUser decide.
    where: { role: { contains: "admin", mode: "insensitive" } },
    select: { id: true, role: true, banned: true, banExpires: true },
  });
  const sent = await prisma.notification.findMany({
    where: {
      kind: NotificationKind.SYSTEM,
      messageKey: SEO_ADMIN_CRITICAL_MESSAGE_KEY,
      userId: { in: users.map((user) => user.id) },
      referenceId: { in: alerts.map((alert) => alert.taskId ?? alert.id) },
    },
    select: { userId: true, referenceId: true },
  });
  let written = 0;
  for (const input of adminSeoAlertNotifications(alerts, users, sent, now)) {
    // After the sync deadline the next run writes the rest: the stored rows key it.
    if (!shouldContinue()) break;
    // A row another run wrote in between is not counted.
    if ((await createNotification(input)).created) written++;
  }
  return { ...counts, sent: written };
}
