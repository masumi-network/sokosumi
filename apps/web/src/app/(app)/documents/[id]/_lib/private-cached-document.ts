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
  const [meta, content] = await Promise.all([
    getDriveResourcesById({ client, path: { id }, query }),
    getDriveResourcesByIdContent({
      client,
      path: { id },
      query,
      parseAs: "text",
    }),
  ]);
  if (!meta.data || content.error || content.data === undefined) return null;
  const resource = meta.data.data;
  if (!(resource.mimeType ?? "text/plain").startsWith("text/")) return null;
  return {
    resource,
    text: content.data as unknown as string,
    etag: content.response?.headers.get("etag") ?? "",
  };
}
