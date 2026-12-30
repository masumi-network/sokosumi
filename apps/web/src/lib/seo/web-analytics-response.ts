import "server-only";
import { z } from "zod";
import { seoServiceNoRedirect } from "@/lib/services/seo.service";
import { seoKeyProviderSchema } from "./connection-provider";
import type { SeoOwner } from "./owner";
import { readSeoResponse } from "./read-response";

const body = z
  .object({
    siteId: z.string().min(1).max(300),
    from: z.iso.date(),
    to: z.iso.date(),
  })
  .strict();

/** The saved reports of this viewer, one per analytics source. */
export function savedSeoWebAnalyticsResponse(
  request: Request,
  owner: SeoOwner,
) {
  return readSeoResponse(request, owner, () =>
    seoServiceNoRedirect.savedWebAnalytics(owner),
  );
}

export function seoWebAnalyticsSitesResponse(
  request: Request,
  owner: SeoOwner,
  provider: string,
) {
  return readSeoResponse(request, owner, async () =>
    seoServiceNoRedirect.webAnalyticsSites(
      owner,
      seoKeyProviderSchema.parse(provider),
    ),
  );
}

/** Reads one site and saves it as this viewer's choice for the source. */
export function readSeoWebAnalyticsResponse(
  request: Request,
  owner: SeoOwner,
  provider: string,
) {
  return readSeoResponse(request, owner, async () =>
    seoServiceNoRedirect.readWebAnalytics(
      owner,
      seoKeyProviderSchema.parse(provider),
      body.parse(await request.json()),
    ),
  );
}
