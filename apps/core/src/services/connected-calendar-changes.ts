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

/**
 * The sync run's longest wait for a trigger create: Composio takes more than
 * 15 s for some connections, and a shorter wait fails them on every run.
 */
export const SUBSCRIBE_CALL_TIMEOUT_MS = 60_000;

const callTimeout = (
  remaining = CHANGE_CALL_TIMEOUT_MS,
  longest = CHANGE_CALL_TIMEOUT_MS,
) => ({
  signal: AbortSignal.timeout(
    Math.min(longest, Math.max(0, Math.floor(remaining))),
  ),
});

async function composioOrThrow() {
  const composio = await getComposio();
  if (!composio) throw new Error("Composio is not configured");
  return composio;
}

/**
 * Asks Composio to send the connection's change notifications; the trigger's
 * id. Throws when it refuses. For the sync run only: it may wait a minute.
 */
export async function subscribeChanges(
  connection: UnsubscribedConnection,
  msRemaining: () => number,
): Promise<string> {
  const composio = await composioOrThrow();
  const { triggerId } = await composio.triggers.create(
    composioEntityId(connection.sokoBotId),
    CHANGE_TRIGGERS[connection.provider],
    { connectedAccountId: connection.composioAccountId },
    callTimeout(msRemaining(), SUBSCRIBE_CALL_TIMEOUT_MS),
  );
  return triggerId;
}

/** One page of the project's calendar change triggers, optionally by account. */
export async function listChangeTriggerPage(
  cursor: string | undefined,
  msRemaining: () => number,
  composioAccountIds?: string[],
) {
  const composio = await composioOrThrow();
  return composio.triggers.listActive(
    {
      ...(composioAccountIds
        ? { connectedAccountIds: composioAccountIds }
        : {}),
      triggerNames: Object.values(CHANGE_TRIGGERS),
      showDisabled: true,
      ...(cursor ? { cursor } : {}),
    },
    callTimeout(msRemaining()),
  );
}

/**
 * Deletes these triggers one by one within the remaining time; one
 * refused delete does not stop the rest. The ids it could not delete.
 */
export async function deleteChangeTriggers(
  triggerIds: string[],
  msRemaining: () => number = () => CHANGE_CALL_TIMEOUT_MS,
): Promise<string[]> {
  if (triggerIds.length === 0) return [];
  const composio = await composioOrThrow();
  const left: string[] = [];
  let firstError: unknown;
  for (const id of triggerIds) {
    const remaining = msRemaining();
    if (remaining <= 0) {
      left.push(id);
      continue;
    }
    try {
      await composio.triggers.delete(id, callTimeout(remaining));
    } catch (error) {
      if (error instanceof Error && "status" in error && error.status === 404)
        continue;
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
    const triggerIds: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await listChangeTriggerPage(
        cursor,
        () => CHANGE_CALL_TIMEOUT_MS,
        ids,
      );
      triggerIds.push(...page.items.map(({ id }) => id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    await deleteChangeTriggers(triggerIds);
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
