"use client";

import type { AgentReview } from "@sokosumi/core-client";
import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { RatingListItem } from "@/components/agents/rating-list-item";
import { Button } from "@/components/ui/button";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
} from "@/components/ui/pagination";

const PAGE_SIZE = 5;

interface ReviewsListProps {
  ratingsWithComments: AgentReview[];
}

export function ReviewsList({ ratingsWithComments }: ReviewsListProps) {
  const t = useTranslations("Components.Agents.Reviews");
  const [currentPage, setCurrentPage] = useState(1);
  const totalPages = Math.ceil(ratingsWithComments.length / PAGE_SIZE);
  const safePage = Math.min(currentPage, Math.max(1, totalPages));
  const currentPageRatings = ratingsWithComments.slice(
    (safePage - 1) * PAGE_SIZE,
    safePage * PAGE_SIZE,
  );

  return (
    <div className="flex h-full flex-col">
      {totalPages > 1 && (
        <div className="mb-4 shrink-0">
          <Pagination>
            <PaginationContent className="p-2">
              <PaginationItem>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() => setCurrentPage(1)}
                  disabled={safePage <= 1}
                  aria-label={t("Pagination.firstPage")}
                >
                  <ChevronsLeft aria-hidden="true" />
                </Button>
              </PaginationItem>
              <PaginationItem>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() => setCurrentPage(Math.max(1, safePage - 1))}
                  disabled={safePage <= 1}
                  aria-label={t("Pagination.previousPage")}
                >
                  <ChevronLeft aria-hidden="true" />
                </Button>
              </PaginationItem>
              <div className="mx-1">
                <p className="text-sm">
                  {t("Pagination.page", { page: safePage, totalPages })}
                </p>
              </div>
              <PaginationItem>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() =>
                    setCurrentPage(Math.min(totalPages, safePage + 1))
                  }
                  disabled={safePage >= totalPages}
                  aria-label={t("Pagination.nextPage")}
                >
                  <ChevronRight aria-hidden="true" />
                </Button>
              </PaginationItem>
              <PaginationItem>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() => setCurrentPage(totalPages)}
                  disabled={safePage >= totalPages}
                  aria-label={t("Pagination.lastPage")}
                >
                  <ChevronsRight aria-hidden="true" />
                </Button>
              </PaginationItem>
            </PaginationContent>
          </Pagination>
        </div>
      )}
      <div className="flex-1 space-y-4">
        {currentPageRatings.map((rating) => (
          <RatingListItem key={rating.id} rating={rating} />
        ))}
      </div>
    </div>
  );
}
