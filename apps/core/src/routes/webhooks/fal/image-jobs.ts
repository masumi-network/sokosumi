import { Hono } from "hono";

import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning } from "@/lib/evlog";
import { parseMedia } from "@/lib/image-studio/fal-client";
import {
  readWebhookHeaders,
  verifyFalWebhook,
} from "@/lib/image-studio/fal-webhook";
import {
  failImageJob,
  settleWithMedia,
} from "@/services/image-studio-jobs.service";

/**
 * fal's completion callback.
 *
 * There is no session here, so authentication is entirely cryptographic:
 * ED25519 over the raw bytes, against fal's published keys, inside a five
 * minute window. Everything that follows is derived from *our* job row, never
 * from the payload — the body names a request id and nothing else it says
 * about scope is trusted.
 *
 * Failures answer 200 on purpose once the signature checks out. fal retries a
 * non-2xx up to 31 times, and retrying will not fix a payload we have already
 * looked at and decided about.
 * Temporary overload is retryable: a busy video settler refuses the delivery
 * before claiming the job or downloading its media.
 */
export function mountFalImageJobsWebhook(app: Hono): void {
  app.post("/fal/image-jobs", async (c) => {
    const raw = new Uint8Array(await c.req.arrayBuffer());

    const verification = await verifyFalWebhook({
      headers: readWebhookHeaders(c.req.raw.headers),
      rawBody: raw,
    });
    if (!verification.ok) {
      // A JWKS failure carries the library's text after its code; that text
      // belongs in `cause`, the code in a field.
      const [reason, ...detail] = verification.reason.split(":");
      recordCoreWarning(
        { operation: "fal_image_job_webhook" },
        {
          message: "Rejected a fal webhook delivery",
          why: "Its signature did not verify against fal's published keys",
          fix: "A guessed or replayed request needs nothing. If genuine deliveries keep failing, check fal's key endpoint and the server clock; the reason field names the check that failed.",
          ...(detail.length > 0 ? { cause: detail.join(":") } : {}),
        },
        { verification: { reason } },
      );
      // 401 rather than 200: an unverified caller gets no signal that the
      // request id it guessed exists, and a genuine delivery that failed
      // verification should be retried rather than silently dropped.
      return c.json({ ok: false }, 401);
    }

    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      return c.json({ ok: true, ignored: "unparseable" }, 200);
    }

    const body = payload as {
      request_id?: unknown;
      status?: unknown;
      payload?: unknown;
      error?: unknown;
    };
    const requestId =
      typeof body.request_id === "string" ? body.request_id : null;
    if (!requestId) return c.json({ ok: true, ignored: "no_request_id" }, 200);

    // Scope comes from here, not from anything fal sent.
    const job = await prisma.projectImageJob.findUnique({
      where: { falRequestId: requestId },
      select: { id: true, status: true },
    });
    if (!job) return c.json({ ok: true, ignored: "unknown_request" }, 200);

    // fal's callback carries no Network, and Image Studio is Mainnet only.
    const scope = createNetworkScope("mainnet");

    if (body.status === "ERROR") {
      // Through the service, not with an `updateMany` of its own. This handler
      // used to write FAILED directly, which meant the one path fal takes to tell
      // us a generation failed was also the one path that never refunded it — a
      // failed generation on preview took eight credits and kept them.
      // `failImageJob` owns settling a failure, including paying it back.
      await failImageJob(
        scope,
        job.id,
        "provider_error",
        typeof body.error === "string" ? body.error : undefined,
      );
      return c.json({ ok: true }, 200);
    }

    const media = parseMedia(body.payload);
    if (media.length === 0) {
      return c.json({ ok: true, ignored: "no_image" }, 200);
    }

    // Idempotent: the asset row is unique per job, so a webhook racing a poll
    // produces one version and one of them loses the insert.
    //
    // The provider's dimensions go with the URL. They used to be dropped here,
    // which is half of why stored assets read 0x0.
    const produced = media[0]!;
    await settleWithMedia(scope, job.id, produced.url, produced, requestId);
    return c.json({ ok: true }, 200);
  });
}

const app = new Hono();
mountFalImageJobsWebhook(app);
export default app;
