import type {
  SokoBotRunCalendarItem,
  WorkspaceCalendarEntry,
} from "@sokosumi/core-client";

/** The Soko Bot's next run, which the viewer may move or skip. */
export type ChangeableBotRun = SokoBotRunCalendarItem & { canChange: true };

export function isChangeableBotRun(
  item: WorkspaceCalendarEntry,
): item is WorkspaceCalendarEntry & ChangeableBotRun {
  return item.kind === "sokoBotRun" && item.canChange;
}
