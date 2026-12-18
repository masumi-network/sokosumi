import "server-only";

import type {
  AdminReferenceImage,
  AdminReferenceImageClaimBody,
  AdminReferenceImageReviewBody,
  AdminReferenceImageReviewResult,
  AdminReferenceImageSummary,
  ListAdminReferenceImagesData,
} from "@sokosumi/core-client";
import { coreClient } from "@/lib/clients/core.client";

export interface ReferenceImagePage {
  images: AdminReferenceImage[];
  total: number;
  nextCursor: string | null;
}

/** The admin reference library review (`/v1/admin/reference-images`). */
export const adminReferenceLibraryService = {
  async list(
    query: NonNullable<ListAdminReferenceImagesData["query"]>,
  ): Promise<ReferenceImagePage> {
    const result = await coreClient.listAdminReferenceImages(query);
    return {
      images: result.data,
      total: result.meta.pagination.total,
      nextCursor: result.meta.pagination.nextCursor ?? null,
    };
  },

  /** Leases the next pending cards to the caller for 15 minutes. */
  claim(body: AdminReferenceImageClaimBody): Promise<AdminReferenceImage[]> {
    return coreClient.claimAdminReferenceImages(body);
  },

  review(
    body: AdminReferenceImageReviewBody,
  ): Promise<AdminReferenceImageReviewResult> {
    return coreClient.reviewAdminReferenceImages(body);
  },

  summary(): Promise<AdminReferenceImageSummary> {
    return coreClient.getAdminReferenceImageSummary();
  },
};
