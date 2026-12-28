"use server";

import {
  resubscribeCmoRecoveryEmails,
  unsubscribeCmoRecoveryEmails,
} from "@sokosumi/core-client";
import { redirect } from "next/navigation";

import { anonymousCoreClient } from "../../lib/core";

/** Turns the token's reminders off or back on; false when Core refused or did not answer. */
async function saveReminders(token: string, on: boolean): Promise<boolean> {
  const save = on ? resubscribeCmoRecoveryEmails : unsubscribeCmoRecoveryEmails;
  try {
    const { error } = await save({
      ...anonymousCoreClient(),
      query: { token },
    });
    return !error;
  } catch {
    return false;
  }
}

/** The page's one button: the reminders go off. `about` keeps the page's words. */
export async function turnRemindersOff(
  token: string,
  about?: "posts",
): Promise<void> {
  const saved = await saveReminders(token, false);
  const next = new URLSearchParams({ token });
  if (about) next.set("about", about);
  next.set(saved ? "off" : "failed", "1");
  redirect(`/unsubscribe?${next.toString()}`);
}

/** The undo after they went off: the reminders come back on. */
export async function undoUnsubscribe(
  token: string,
  about?: "posts",
): Promise<void> {
  const saved = await saveReminders(token, true);
  if (saved) redirect("/unsubscribe/undone");
  const next = new URLSearchParams({ token, off: "1", failed: "1" });
  if (about) next.set("about", about);
  redirect(`/unsubscribe?${next.toString()}`);
}
