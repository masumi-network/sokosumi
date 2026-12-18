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

/** One Composio call's longest wait, retries included; a request path never waits longer. */
export const CHANGE_CALL_TIMEOUT_MS = 15_000;

const callTimeout = () => ({
  signal: AbortSignal.timeout(CHANGE_CALL_TIMEOUT_MS),
});

async function composioOrThrow() {
  const composio = await getComposio();
  if (!composio) throw new Error("Composio is not configured");
  return composio;
}

/** Asks Composio to send the connection's change notifications; the trigger's id. Throws when it refuses. */
export async function subscribeChanges(
  connection: UnsubscribedConnection,
): Promise<string> {
  const composio = await composioOrThrow();
  const { triggerId } = await composio.triggers.create(
    composioEntityId(connection.sokoBotId),
    CHANGE_TRIGGERS[connection.provider],
    { connectedAccountId: connection.composioAccountId },
    callTimeout(),
  );
  return triggerId;
}

/** Every change trigger of the project, on all its pages, or of these accounts only. */
export async function listChangeTriggers(
  composioAccountIds?: string[],
): Promise<{ id: string; connectedAccountId: string }[]> {
  const composio = await composioOrThrow();
  const triggers: { id: string; connectedAccountId: string }[] = [];
  let cursor: string | undefined;
  do {
    const page = await composio.triggers.listActive(
      {
        ...(composioAccountIds
          ? { connectedAccountIds: composioAccountIds }
          : {}),
        triggerNames: Object.values(CHANGE_TRIGGERS),
        showDisabled: true,
        ...(cursor ? { cursor } : {}),
      },
      callTimeout(),
    );
    for (const { id, connectedAccountId } of page.items)
      triggers.push({ id, connectedAccountId });
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return triggers;
}

/**
 * Deletes these triggers one by one while `shouldContinue` allows; one
 * refused delete does not stop the rest. The ids it could not delete.
 */
export async function deleteChangeTriggers(
  triggerIds: string[],
  shouldContinue: () => boolean = () => true,
): Promise<string[]> {
  if (triggerIds.length === 0) return [];
  const composio = await composioOrThrow();
  const left: string[] = [];
  let firstError: unknown;
  for (const id of triggerIds) {
    if (!shouldContinue()) {
      left.push(id);
      continue;
    }
    try {
      await composio.triggers.delete(id, callTimeout());
    } catch (error) {
      firstError ??= error;
      left.push(id);
    }
  }
  if (firstError)
    recordCoreWarning(
      { operation: "calendar_changes_unsubscribe" },
      {
        message: "Could not delete a calendar's change triggers at Composio",
        why: "Composio refused or did not answer the delete",
        fix: "None needed: the calendar sync run deletes change triggers no synced calendar holds, and a notification for a calendar without a copy does no work.",
        cause: firstError,
      },
      { triggerIds: left },
    );
  return left;
}

/**
 * Deletes the change triggers of these connections' Composio accounts (other
 * providers are skipped), before the account goes. Best effort: a failure is
 * a warning, and the sync run's reconcile retries what is left of an account
 * this database still holds.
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
    const triggers = await listChangeTriggers(ids);
    await deleteChangeTriggers(triggers.map((trigger) => trigger.id));
  } catch (error) {
    recordCoreWarning(
      { operation: "calendar_changes_unsubscribe" },
      {
        message: "Could not list a calendar's change triggers at Composio",
        why: "Composio refused or did not answer the listing",
        fix: "None needed while the connection is still in Sokosumi: the calendar sync run deletes its triggers. For a deleted account, delete the triggers of these accounts in the Composio dashboard.",
        cause: error,
      },
      { composioAccountIds: ids },
    );
  }
}
