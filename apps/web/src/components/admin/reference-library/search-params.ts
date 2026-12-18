import {
  type AdminReferenceImageClaimBody,
  ReferenceImageReviewStatus,
} from "@sokosumi/core-client";
import {
  createLoader,
  parseAsNumberLiteral,
  parseAsString,
  parseAsStringLiteral,
} from "nuqs/server";

export const REFERENCE_LIBRARY_VIEWS = ["review", "library"] as const;
export const REVIEW_PRIORITIES = [1, 2, 3, 4] as const;

/** The `/admin/reference-library` URL, read by the page and its controls. */
export const referenceLibraryParsers = {
  view: parseAsStringLiteral(REFERENCE_LIBRARY_VIEWS).withDefault("review"),
  status: parseAsStringLiteral(
    Object.values(ReferenceImageReviewStatus),
  ).withDefault("PENDING"),
  priority: parseAsNumberLiteral(REVIEW_PRIORITIES),
  kind: parseAsString,
  cursor: parseAsString,
};

export const loadReferenceLibrarySearchParams = createLoader(
  referenceLibraryParsers,
);

/** The deck's claim for the filters in the URL; no priority is Core's default queue. */
export function claimInput(
  priority: (typeof REVIEW_PRIORITIES)[number] | null,
  kind: string | null,
): AdminReferenceImageClaimBody {
  return {
    limit: 20,
    ...(priority ? { priorities: [priority] } : {}),
    ...(kind ? { kind } : {}),
  };
}
