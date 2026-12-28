import "server-only";

import {
  type FileResource,
  getDriveResourcesById,
  getDriveResourcesByIdContent,
} from "@sokosumi/core-client";
import { cacheLife } from "next/cache";
import { createCoreGeneratedClient } from "@/lib/clients/core.client";
import { PREFETCHED_CONTENT_STALE_SECONDS } from "@/lib/navigation/prefetched-content-stale-time";

export interface LoadedDocument {
  resource: FileResource;
  text: string;
  /** Sent back as `If-Match` on save. */
  etag: string;
}

/**
 * The file's metadata and text in one private-cached read: both requests go
 * out together, so the page waits for the slower one, never for one then the
 * other. Null when there is no such file or it is not text.
 */
export async function getPrivateCachedDocument(
  id: string,
  organizationId: string | null,
): Promise<LoadedDocument | null> {
  "use cache: private";
  cacheLife({ stale: PREFETCHED_CONTENT_STALE_SECONDS });
  const client = await createCoreGeneratedClient();
  const query = organizationId
    ? { scope: "org" as const, organizationId }
    : { scope: "me" as const };
  const readContent = () =>
    getDriveResourcesByIdContent({
      client,
      path: { id },
      query,
      parseAs: "text",
    });
  const [meta, first] = await Promise.all([
    getDriveResourcesById({ client, path: { id }, query }),
    readContent(),
  ]);
  // A name written again soon after a delete answers 404 from storage for
  // up to ~15 s although the file exists. Wait that out rather than showing
  // "not found" for a document that is there.
  let content = first;
  for (
    let attempt = 1;
    meta.data && content.response?.status === 404 && attempt < 8;
    attempt += 1
  ) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    content = await readContent();
  }
  if (!meta.data || content.error || content.data === undefined) return null;
  const resource = meta.data.data;
  if (!(resource.mimeType ?? "text/plain").startsWith("text/")) return null;
  return {
    resource,
    // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
    text: content.data as unknown as string,
    etag: content.response?.headers.get("etag") ?? "",
  };
}
