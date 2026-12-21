import { getAdminSeoAuditReport } from "@sokosumi/core-client";
import { z } from "zod";
import { requireAdminSession } from "@/lib/auth/admin-access";
import { createCoreGeneratedClient } from "@/lib/clients/core.client";

const path = z.object({
  id: z.uuid(),
  format: z.enum(["pdf", "markdown", "json"]),
});
const formats = {
  pdf: ["application/pdf", "pdf"],
  markdown: ["text/markdown", "md"],
  json: ["application/json", "json"],
} as const;

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string; format: string }> },
) {
  await requireAdminSession();
  const params = path.safeParse(await context.params);
  const headers = new Headers({
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cross-origin-resource-policy": "same-origin",
  });
  const unavailable = () =>
    new Response("Report unavailable", { status: 404, headers });
  if (!params.success) return unavailable();
  const { id, format } = params.data;
  const { response } = await getAdminSeoAuditReport({
    client: await createCoreGeneratedClient(),
    path: params.data,
    cache: "no-store",
    redirect: "error",
    parseAs: "stream",
    signal: request.signal,
  });
  const [type, extension] = formats[format];
  if (
    response?.status !== 200 ||
    !response.body ||
    response.headers.get("content-type")?.split(";")[0] !== type
  ) {
    if (!response?.bodyUsed) await response?.body?.cancel();
    return unavailable();
  }
  const inline = new URL(request.url).searchParams.get("view") === "1";
  headers.set(
    "Content-Type",
    inline && format !== "pdf" ? "text/plain; charset=utf-8" : type,
  );
  if (format !== "pdf")
    headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
  headers.set(
    "Content-Disposition",
    (inline ? "inline" : "attachment") +
      '; filename="seo-audit-' +
      id +
      "." +
      extension +
      '"',
  );
  return new Response(response.body, { headers });
}
