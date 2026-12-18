import { getComposio } from "@/clients/composio.client";
import { getEnv } from "@/config/env";
import { recordCoreWarning } from "@/lib/evlog";
import { composioEntityId } from "@/services/composio-integration-tools.service";
import type {
  CalendarProvider,
  UnsubscribedConnection,
} from "@/services/connected-calendar-store";

/**
 * Provider change notifications for stored calendars (ADR 0089, Change
 * notifications): one Composio trigger per connection whose events Composio
 * posts to `POST /v1/webhooks/composio`. Off, with no Composio call, until
 * COMPOSIO_WEBHOOK_SECRET is set.
 */

/** The trigger that fires on a created, changed or deleted event, per provider. */
export const CHANGE_TRIGGERS: Record<CalendarProvider, string> = {
  googlecalendar: "GOOGLECALENDAR_GOOGLE_CALENDAR_EVENT_SYNC_TRIGGER",
  outlook: "OUTLOOK_EVENT_CHANGE_TRIGGER",
};

export function changeTriggerProvider(
  triggerSlug: string,
): CalendarProvider | null {
  for (const [provider, slug] of Object.entries(CHANGE_TRIGGERS))
    if (slug === triggerSlug) return provider as CalendarProvider;
  return null;
}

/** The secret Composio signs notifications with; null while notifications are off. */
export function changeWebhookSecret(): string | null {
  return getEnv().COMPOSIO_WEBHOOK_SECRET ?? null;
}

/** Asks Composio to send the connection's change notifications. Throws when it refuses. */
export async function subscribeChanges(
  connection: UnsubscribedConnection,
): Promise<void> {
  const composio = await getComposio();
  if (!composio) throw new Error("Composio is not configured");
  await composio.triggers.create(
    composioEntityId(connection.sokoBotId),
    CHANGE_TRIGGERS[connection.provider],
    { connectedAccountId: connection.composioAccountId },
  );
}

/**
 * Deletes the change triggers of these connections' Composio accounts (other
 * providers are skipped), before the account goes or once its copy is no
 * longer kept. Best effort: a failure is a warning, and a notification for a
 * connection without a copy does no work.
 */
export async function unsubscribeChanges(
  connections: { provider: string; composioAccountId: string }[],
): Promise<void> {
  const ids = [
    ...new Set(
      connections
        .filter((connection) =>
          Object.hasOwn(CHANGE_TRIGGERS, connection.provider),
        )
        .map((connection) => connection.composioAccountId),
    ),
  ];
  if (ids.length === 0 || !changeWebhookSecret()) return;
  try {
    const composio = await getComposio();
    if (!composio) return;
    let cursor: string | undefined;
    do {
      const page = await composio.triggers.listActive({
        connectedAccountIds: ids,
        triggerNames: Object.values(CHANGE_TRIGGERS),
        showDisabled: true,
        ...(cursor ? { cursor } : {}),
      });
      for (const trigger of page.items)
        await composio.triggers.delete(trigger.id);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
  } catch (error) {
    recordCoreWarning(
      { operation: "calendar_changes_unsubscribe" },
      {
        message:
          "Could not delete a calendar's change notifications at Composio",
        why: "Composio refused listing or deleting the triggers",
        fix: "Notifications for a calendar without a copy do no work. Delete the triggers of these accounts in the Composio dashboard.",
        cause: error,
      },
      { composioAccountIds: ids },
    );
  }
}
