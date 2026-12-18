import { getEnv } from "@/config/env";

// Full recordings use up to 64 MiB plus 30 MiB of evidence and JSON framing.
const STEP_BYTES = 96 * 1024 * 1024;

/** Only called with a server-resolved Task. The caller authorizes the kind of evidence. */
export async function workerRecord(taskId: string, index: number | "delivery") {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(taskId)) return;
  const { SEO_AUDIT_SNAPSHOT_ENDPOINT: endpoint, SEO_AUDIT_SNAPSHOT_KEY: key } =
    getEnv();
  if (!endpoint || !key) return;
  const url = new URL(endpoint);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return;
  url.pathname = url.pathname.replace(/\/$/, "") + "/" + taskId + "/" + index;
  try {
    const response = await fetch(url, {
      headers: {
        authorization: "Bearer " + key,
        ...(index !== "delivery" && { "x-seo-step-download": "full-v1" }),
      },
      signal: AbortSignal.timeout(index === "delivery" ? 1500 : 90_000),
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok || !response.body) return;
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > (index === "delivery" ? 65_536 : STEP_BYTES)) {
        await reader.cancel();
        return;
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  } catch {
    return;
  }
}
