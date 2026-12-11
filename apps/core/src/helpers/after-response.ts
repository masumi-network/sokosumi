import * as Sentry from "@sentry/node";
import { waitUntil } from "@vercel/functions";
import { publishChatRoomMessageRealtime } from "@/helpers/chat-room-message-realtime";
import { runAsBackgroundWork } from "@/lib/evlog";

/**
 * Best-effort fan-out about a saved row (an Ably event, a refresh signal) runs
 * here, never `await`ed in front of the response. The saved row is the source
 * of truth and open clients recover through their poll (ADR 0014). A stalled
 * publish held a request for 15 s before this (SOKOSUMI-CORE-60). Several
 * publishes that must reach clients in order go in one `work`. A failure is
 * reported on its own, never on the request's event. Routes that must stay
 * awaited say why with an `awaited-publish:` comment, which
 * `scripts/ci/__tests__/repo-conventions.test.mjs` requires.
 */
export function afterResponse(work: () => Promise<unknown>): void {
  waitUntil(
    runAsBackgroundWork(async () => {
      try {
        await work();
      } catch (error) {
        Sentry.captureException(error, {
          tags: { error_type: "after_response_publish" },
        });
      }
    }),
  );
}

/** The chat message `create` event: the send itself is already saved. */
export function publishCreateAfterResponse(
  message: Parameters<typeof publishChatRoomMessageRealtime>[0],
): void {
  afterResponse(() => publishChatRoomMessageRealtime(message, "create"));
}
