import { ReferenceImageReviewStatus } from "@sokosumi/core-client";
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
