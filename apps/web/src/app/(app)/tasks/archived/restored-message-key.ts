import type { TaskStatus } from "@sokosumi/core-client";

/** Says so when a waiting Task came back as a Draft, so nothing runs unseen. */
export function restoredMessageKey(before: TaskStatus, after: TaskStatus) {
  return after === "DRAFT" && before !== "DRAFT"
    ? "restoredAsDraft"
    : "restored";
}
