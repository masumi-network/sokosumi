"use client";

import type {
  GetUsersByIdPreferencesResponse,
  NotificationPreference,
} from "@sokosumi/core-client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { getEnvPublicConfig } from "@/config/env.public";
import { usePushPreference } from "@/hooks/effects/use-push-preference";
import { useSession } from "@/lib/auth/auth.client";
import { preferencesBrowserClient } from "@/lib/clients/core.preferences.browser.client";
import {
  getMyPreferencesQueryKey,
  getMyPreferencesQueryOptions,
} from "@/queries/preferences";
import {
  categoryChannels,
  cellsFor,
  type DeliveryChange,
  type GroupSpec,
  groupPreset,
  type KindSpec,
  NOTIFICATION_GROUPS,
  type NotificationCategory,
  type PresetSpec,
  type PresetState,
  type PushBlock,
  type StoredChannel,
} from "./notification-delivery";

export interface KindChoice {
  spec: KindSpec;
  channels: StoredChannel[];
  saving: boolean;
}

export interface GroupChoice {
  spec: GroupSpec;
  /** The situations worth offering for the kinds that came back. */
  presets: readonly PresetSpec[];
  /** The situation its cells are in, or that the reader set them one by one. */
  preset: PresetState;
  kinds: KindChoice[];
  saving: boolean;
}

/** This browser's own subscription, as the one cell that drops it. */
export interface DeviceChoice {
  /** A push write is in flight. The cell stays reachable, and does nothing. */
  saving: boolean;
  /** Drops it. There is no other direction: the row is only drawn while it stands. */
  onSilence: () => void;
}

export interface NotificationDelivery {
  groups: GroupChoice[];
  /**
   * Why this browser cannot show a push, when it cannot.
   *
   * Null covers both a browser that can and one that has not answered yet: the
   * capability read needs `window`, so it lands after the first paint, and a
   * column drawn dead in the meantime would tell every reader on every browser
   * that theirs cannot push.
   */
  pushBlock: PushBlock | null;
  /**
   * Whether any kind is asking for a push at all.
   *
   * The banner reads it with `pushBlock`: a browser that cannot show a push is
   * only worth saying something about while something is trying to arrive on
   * it. With every banner cell off, nothing is going wrong.
   */
  pushWanted: boolean;
  /** A push write is in flight, so the banner's button waits for it. */
  pushSaving: boolean;
  pushFailed: boolean;
  /**
   * Subscribes this browser, asking the browser for the permission if it has
   * not been asked. The same path a push cell takes, from the banner instead.
   */
  activatePush: () => Promise<void>;
  /**
   * This browser, while a push is arriving on it and there is one to stop.
   *
   * Null wherever the row would answer nothing: with no kind asking for a
   * push, before the browser has answered, and in every state the banner
   * already covers. The row and the banner are two halves of one answer about
   * this browser, and only one of them is ever on screen.
   */
  device: DeviceChoice | null;
  /**
   * An answer is still coming.
   *
   * Told apart from an answer with nothing in it, because the two want
   * different pages: one waits, and the other has to say so.
   *
   * A read that cannot run is not waiting. Without a session the preferences
   * query stays disabled, and a disabled query reports pending for as long as
   * the page is open, so asking it alone would wait for an answer nobody is
   * fetching.
   */
  loading: boolean;
  /**
   * The read did not land, and there is nothing cached to draw instead.
   *
   * Told apart from `loading` because the page has to say two different
   * things: one waits, and the other has to explain. Without it a read that
   * failed looks exactly like a read that is slow, and the rows are missing
   * either way with nothing on the page to account for them.
   *
   * A refetch that fails over rows already on screen is not this. The reader
   * is looking at the stored answer, and a line saying it did not load would
   * be talking about something they can see.
   */
  failed: boolean;
  /**
   * Writes every named category, each on its own channels, in one request.
   *
   * One request rather than one per kind, so a preset cannot land half applied
   * with the reader watching its kinds settle one by one.
   */
  setDeliveries: (changes: readonly DeliveryChange[]) => Promise<void>;
}

/**
 * The notification kinds as the reader decides about them, and the one path
 * that writes them.
 *
 * Core answers with every cell resolved, so a kind it stops sending disappears
 * from this list without a second edit here. A group whose kinds are all
 * missing is dropped rather than drawn with nothing in it.
 */
export function useNotificationDelivery(): NotificationDelivery {
  const t = useTranslations("App.Account.Notifications");
  const { data: session, isPending: sessionPending } = useSession();
  const userId = session?.user.id;
  const queryClient = useQueryClient();
  const {
    data: preferences,
    isPending,
    isError,
  } = useQuery(getMyPreferencesQueryOptions(userId));
  const push = usePushPreference(userId);
  const [saving, setSaving] = useState<readonly NotificationCategory[]>([]);

  const [failedPush, setFailedPush] = useState<{
    userId: string;
    changes: readonly DeliveryChange[];
  } | null>(null);

  const cells = preferences?.data.notificationPreferences ?? [];
  const present = new Set(cells.map((cell) => cell.category));

  const groups: GroupChoice[] = NOTIFICATION_GROUPS.flatMap((spec) => {
    const kinds = spec.kinds.filter((kind) => present.has(kind.category));

    if (kinds.length === 0) {
      return [];
    }

    // A group Core answered only part of is one no situation can speak for.
    // Each is written as the whole group: its sentence names rows that are not
    // on screen, and two of them can come to write the same cells, so the rail
    // would light a word the reader did not press. The rows still answer for
    // themselves, one kind at a time.
    const presets = kinds.length === spec.kinds.length ? spec.presets : [];

    return [
      {
        spec,
        presets,
        preset: groupPreset(cells, presets, kinds),
        kinds: kinds.map((kind) => ({
          spec: kind,
          channels: categoryChannels(cells, kind.category),
          saving: saving.includes(kind.category),
        })),
        saving: kinds.some((kind) => saving.includes(kind.category)),
      },
    ];
  });

  /**
   * Writes the given cells into the cached matrix, leaving every other cell as
   * it stands. A rollback that restored a whole snapshot would undo a different
   * kind's write that landed while this one was in flight.
   */
  function paint(written: readonly NotificationPreference[]) {
    queryClient.setQueryData<GetUsersByIdPreferencesResponse>(
      getMyPreferencesQueryKey(userId),
      (current) =>
        current && {
          ...current,
          data: {
            ...current.data,
            notificationPreferences: current.data.notificationPreferences.map(
              (candidate) => {
                const next = written.find(
                  (cell) =>
                    cell.category === candidate.category &&
                    cell.channel === candidate.channel,
                );

                return next
                  ? { ...candidate, enabled: next.enabled }
                  : candidate;
              },
            ),
          },
        },
    );
  }

  /**
   * Turns push on from the control the reader actually pressed.
   *
   * Asking for a push is a clear enough request to prompt for the browser
   * permission. A refusal still records the preference: account consent and
   * this browser's subscription are separate, and dropping the preference
   * because one browser said no would be the wrong half to lose.
   *
   * Two things can be missing, and consent standing does not imply the other.
   * Signing out drops this browser's subscription and leaves consent where it
   * was, and clearing site data drops it without asking anyone. So a browser
   * that holds no subscription subscribes here, under the same press. Without
   * that, the cells would sit on and this browser would never push again.
   */
  async function activatePushIfNeeded(
    changes: readonly DeliveryChange[],
  ): Promise<boolean> {
    // One push write at a time, across every row. The busy flag the rows hold
    // is per kind, so two kinds can ask within one write of each other: the
    // second would read the same stale answer as the first, subscribe on top
    // of it, and release the shared row while the first is still running.
    if (!userId) {
      toast.error(t("error"));
      return false;
    }
    if (push.isSaving || !push.canToggleAccount) {
      return true;
    }

    const env = getEnvPublicConfig();
    const needsDeviceActivation =
      (!push.isAccountEnabled || !push.isDeviceEnabled) &&
      push.isSupported === true &&
      !push.isBlocked;
    if (
      env.NEXT_PUBLIC_VERCEL_ENV === "preview" &&
      needsDeviceActivation &&
      !window.confirm(
        t("previewPushConfirmation", {
          branch: env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_REF ?? "preview",
          origin: window.location.origin,
        }),
      )
    ) {
      return false;
    }

    try {
      if (push.isAccountEnabled) {
        // `canToggleDevice` carries the rest of the answer: a session, a
        // browser that can subscribe, and consent already on.
        if (push.isDeviceEnabled || !push.canToggleDevice) {
          return true;
        }

        await push.setDeviceEnabled(true);
        toast.success(t("pushEnabledSuccess"));
        return true;
      }

      const subscribedHere = await push.setAccountEnabled(true);
      toast.success(
        subscribedHere
          ? t("pushEnabledSuccess")
          : t("pushEnabledOtherDevicesSuccess"),
      );
      return true;
    } catch (error) {
      console.error(
        "Failed to activate push from a delivery control",
        error instanceof Error ? error.name : "UnknownError",
      );
      setFailedPush({ userId, changes });
      return false;
    }
  }

  /**
   * Takes the account-wide consent back once no kind is left on the banner.
   *
   * Consent and the cells are two separate answers, and Core's publish gate
   * reads both, so clearing every banner cell already stops every push. What
   * stays behind is the consent, which nothing else on this page writes: a
   * reader who silenced push row by row would keep an account that still says
   * push is welcome, until they sign out. It is released here so the two
   * answers say the same thing.
   *
   * Read the current cached matrix, because the answer is about every kind
   * and another row can change while this write waits for Core.
   *
   * A failure is logged and no more than that. The reader's own write landed,
   * no push arrives either way, and a toast would report a failure against
   * something they did not ask for.
   */
  async function releasePushIfSilent() {
    const current = queryClient.getQueryData<GetUsersByIdPreferencesResponse>(
      getMyPreferencesQueryKey(userId),
    );
    const silent =
      current?.data.notificationPreferences.every(
        (cell) => cell.channel !== "OS_BANNER" || !cell.enabled,
      ) ?? false;

    // Same one-write-at-a-time rule the activation keeps, and the same reason.
    if (
      !silent ||
      !push.isAccountEnabled ||
      !push.canToggleAccount ||
      push.isSaving
    ) {
      return;
    }

    try {
      await push.setAccountEnabled(false);
    } catch (error) {
      console.error("Failed to release the push consent", error);
    }
  }

  async function setDeliveries(changes: readonly DeliveryChange[]) {
    const categories = changes.map((change) => change.category);
    const written = cellsFor(cells, changes);

    if (written.length === 0) {
      return;
    }

    const previous = written.map((change) => ({
      ...change,
      enabled:
        cells.find(
          (cell) =>
            cell.category === change.category &&
            cell.channel === change.channel,
        )?.enabled ?? false,
    }));

    // Every push needs the account-wide opt-in, so a write that leaves one on
    // asks for it. Asking only about a cell this write turns on would miss the
    // reader whose push cells were on from the start, which is where a reader
    // starts: nothing would ever prompt, and no push would arrive.
    const asksForPush = written.some(
      (change) => change.channel === "OS_BANNER" && change.enabled,
    );

    // A later edit to the same rows supersedes their pending retry.
    if (
      failedPush &&
      failedPush.changes !== changes &&
      failedPush.changes.some(({ category }) => categories.includes(category))
    ) {
      setFailedPush(null);
    }

    // Marked busy before the prompt, which waits on a person. A second press
    // on the same group while it stands would land its write, then have this
    // one overwrite it on the way back.
    setSaving((current) => [...current, ...categories]);

    try {
      if (asksForPush) {
        if (!(await activatePushIfNeeded(changes))) return;
        setFailedPush(null);
      }

      // Painted after the consent, never before it. Recording the consent
      // seeds this same cache with the answer its own write returned, and
      // that answer predates this one: painting first would show the new
      // delivery, then drop back to the old one under a busy row.
      paint(written);

      await preferencesBrowserClient.patchMyPreferences({
        notificationPreferences: written.map((cell) => ({
          category: cell.category,
          channel: cell.channel,
          enabled: cell.enabled,
        })),
      });

      // A read that started before this write can answer after it, carrying
      // the matrix as it stood before.
      await queryClient.cancelQueries({
        queryKey: getMyPreferencesQueryKey(userId),
      });
      await releasePushIfSilent();
    } catch (error) {
      console.error(
        "Failed to update the notification preference",
        error instanceof Error ? error.name : "UnknownError",
      );
      paint(previous);
      toast.error(t("error"));

      // The cache notifies its readers on a macrotask, so this rollback is
      // not on screen yet, and the busy flag below is plain state that lands
      // sooner. A row reads "the write settled" from that flag and says where
      // the kind arrives now: cleared first, it would read the channels the
      // write failed to store and report them as stored, then fall silent
      // when the rollback took the sentence back down. Same delay, queued
      // after the cache's, so the flag follows the paint.
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    } finally {
      setSaving((current) =>
        current.filter((candidate) => !categories.includes(candidate)),
      );
    }
  }

  /**
   * Why no push arrives on this browser, when none does.
   *
   * `isSupported` is null until the mount read lands, so only an explicit
   * false is an answer. A blocked browser can be told apart from one that
   * cannot push at all, and the two need different words.
   *
   * A browser that can push and holds no subscription is the third: consent
   * stands, the cells are on, and nothing reaches this browser until a press
   * subscribes it again. `canToggleDevice` carries the rest of that sentence,
   * a session and standing consent included, and `isDeviceKnown` keeps the
   * mount read from reporting every browser as missing on the first paint.
   */
  const pushBlock: PushBlock | null = readPushBlock();

  function readPushBlock(): PushBlock | null {
    if (push.isSupported === false) {
      // An iPhone or iPad outside the installed app reaches here with every
      // other browser that has no push, and is the only one of them with a
      // way out. It gets the instruction; the rest keep the plain statement.
      return push.isInstallable ? "installable" : "unsupported";
    }

    if (push.isBlocked) {
      return "denied";
    }

    return push.canToggleDevice && push.isDeviceKnown && !push.isDeviceEnabled
      ? "unsubscribed"
      : null;
  }

  const pushWanted = cells.some(
    (cell) => cell.channel === "OS_BANNER" && cell.enabled,
  );

  /**
   * Drops this browser's own subscription, and nothing else.
   *
   * The account consent and every cell stay where they were, so the reader's
   * other devices carry on: they asked for quiet here, not on their phone.
   * Turning it back on is the banner's press, which has the account consent to
   * consider as well and already knows how.
   */
  async function silenceThisBrowser() {
    if (push.isSaving || !push.canToggleDevice) {
      return;
    }

    try {
      await push.setDeviceEnabled(false);
      toast.success(t("deviceDisabledSuccess"));
    } catch (error) {
      console.error("Failed to silence push on this browser", error);
      toast.error(t("pushError"));
    }
  }

  const retry = failedPush?.userId === userId ? failedPush : null;

  return {
    groups,
    pushBlock,
    pushWanted,
    pushSaving: push.isSaving,
    pushFailed: retry !== null,
    activatePush: async () => {
      if (retry?.changes.length) {
        await setDeliveries(retry.changes);
      } else if (await activatePushIfNeeded([])) {
        setFailedPush(null);
      }
    },
    // Only while a push is actually arriving here. A row for a browser
    // nothing is trying to reach answers a question nobody asked, and every
    // other state of this browser is what the banner is for: it says a push
    // will not arrive and offers to fix that, where this says one will and
    // offers to stop it. `pushBlock` being null is the whole of "this browser
    // is subscribed and can push", so it carries the rest of the sentence.
    device:
      !retry && pushWanted && push.isDeviceEnabled && pushBlock === null
        ? {
            saving: push.isSaving,
            onSilence: () => {
              void silenceThisBrowser();
            },
          }
        : null,
    loading: sessionPending || (Boolean(userId) && isPending),
    failed: Boolean(userId) && isError && preferences === undefined,
    setDeliveries,
  };
}
