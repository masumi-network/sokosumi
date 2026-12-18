"use client";

import {
  type AdminReferenceImage,
  ReferenceImageReviewStatus,
  type ReferenceImageReviewStatusCounts,
} from "@sokosumi/core-client";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useQueryStates } from "nuqs";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { bulkReviewReferenceImagesAction } from "@/lib/actions/admin-reference-library/action";
import { cn } from "@/lib/utils";

import { ReferenceImageMeta } from "./reference-image-meta";
import { referenceLibraryParsers } from "./search-params";

type Status = ReferenceImageReviewStatus;

const STATUSES = Object.values(ReferenceImageReviewStatus);

interface ReferenceLibraryGridProps {
  status: Status;
  priority: number | null;
  kind: string | null;
  /** The cursor this page was read from; null on the first page. */
  cursor: string | null;
  images: AdminReferenceImage[];
  total: number;
  nextCursor: string | null;
  counts: ReferenceImageReviewStatusCounts;
}

/** The statuses an image on a tab can move to, in button order. */
function targetsFor(status: Status): Status[] {
  if (status === "REMOVED") return ["KEPT"];
  return (["REMOVED", "UNSURE", "KEPT"] as const).filter(
    (target) => target !== status,
  );
}

export function ReferenceLibraryGrid({
  status,
  priority,
  kind,
  cursor,
  images,
  total,
  nextCursor,
  counts,
}: ReferenceLibraryGridProps) {
  const t = useTranslations("App.Admin.ReferenceLibrary");
  const formatter = useFormatter();
  const [isNavigating, startNavigation] = useTransition();
  const [params, setParams] = useQueryStates(
    {
      status: referenceLibraryParsers.status,
      cursor: referenceLibraryParsers.cursor,
    },
    { shallow: false, history: "push", startTransition: startNavigation },
  );

  // The cursors visited in order (null is the first page). Previous is the
  // one before the page on screen, so browser Back cannot skew it; a new tab
  // or filter starts the trail again.
  const listScope = `${status}|${priority ?? ""}|${kind ?? ""}`;
  const [visited, setVisited] = useState({
    scope: listScope,
    cursors: [] as (string | null)[],
  });
  const trail = visited.scope === listScope ? visited.cursors : [];
  const position = trail.lastIndexOf(cursor);
  const previousCursor = position > 0 ? (trail[position - 1] ?? null) : null;

  const pageScope = `${listScope}|${cursor ?? ""}`;
  const [selection, setSelection] = useState({
    scope: pageScope,
    ids: new Set<string>(),
  });
  const selected =
    selection.scope === pageScope ? selection.ids : new Set<string>();

  // Images moved off a tab stay hidden on that tab only, until the refresh
  // drops them; on the tab they moved to they show at once.
  const [hidden, setHidden] = useState<ReadonlyMap<string, Status>>(new Map());
  const [openId, setOpenId] = useState<string | null>(null);

  const visible = images.filter((image) => hidden.get(image.id) !== status);
  const openImage = visible.find((image) => image.id === openId) ?? null;

  function hideFrom(ids: string[], tab: Status | null) {
    setHidden((prev) => {
      const next = new Map(prev);
      for (const id of ids) {
        if (tab) next.set(id, tab);
        else next.delete(id);
      }
      return next;
    });
  }

  function toggle(id: string, checked: boolean) {
    const ids = new Set(selected);
    if (checked) ids.add(id);
    else ids.delete(id);
    setSelection({ scope: pageScope, ids });
  }

  function doneMessage(from: Status, to: Status, count: number) {
    return from === "REMOVED"
      ? t("grid.restored", { count })
      : t(`grid.done.${to}`, { count });
  }

  async function review(ids: string[], to: Status) {
    const from = status;
    hideFrom(ids, from);
    setSelection({ scope: pageScope, ids: new Set() });
    setOpenId(null);

    // The action re-renders the page: new tab counts, the page refilled.
    const result = await bulkReviewReferenceImagesAction({
      input: { ids, status: to },
    });
    if (!result.ok) {
      hideFrom(ids, null);
      toast.error(t("grid.reviewFailed"));
      return;
    }
    // Undo reverts only these ids, back to the tab they came from.
    toast.success(doneMessage(from, to, ids.length), {
      action: {
        label: t("actions.undo"),
        onClick: () => void revert(ids, from),
      },
    });
  }

  async function revert(ids: string[], from: Status) {
    const result = await bulkReviewReferenceImagesAction({
      input: { ids, status: from },
    });
    if (!result.ok) {
      toast.error(t("undoFailed"));
      return;
    }
    hideFrom(ids, null);
    toast.success(t("grid.undone"));
  }

  function goNext() {
    if (!nextCursor) return;
    const base = position >= 0 ? trail.slice(0, position + 1) : [cursor];
    setVisited({ scope: listScope, cursors: [...base, nextCursor] });
    void setParams({ cursor: nextCursor });
  }

  function goPrevious() {
    void setParams({ cursor: previousCursor });
  }

  function actionLabel(target: Status) {
    if (status === "REMOVED") return t("actions.restore");
    if (target === "REMOVED") return t("actions.remove");
    if (target === "KEPT") return t("actions.keep");
    return t("actions.unsure");
  }

  const selectionTargets = targetsFor(status).filter(
    (target) => target !== "UNSURE",
  );

  return (
    <Tabs
      value={params.status}
      onValueChange={(value) =>
        void setParams({ status: value as Status, cursor: null })
      }
    >
      <TabsList className="max-w-full justify-start overflow-x-auto">
        {STATUSES.map((value) => (
          <TabsTrigger key={value} value={value}>
            {t(`statuses.${value}`)}
            <span className="text-muted-foreground tabular-nums">
              {formatter.number(counts[value])}
            </span>
          </TabsTrigger>
        ))}
      </TabsList>

      <TabsContent
        value={params.status}
        aria-busy={isNavigating}
        className={cn(
          HOLDER_CLASS,
          "space-y-2 transition-opacity",
          isNavigating && "opacity-60",
        )}
      >
        <div className="flex min-h-9 flex-wrap items-center gap-2 px-2">
          {selected.size > 0 ? (
            <>
              <p className="text-sm font-medium tabular-nums">
                {t("grid.selected", { count: formatter.number(selected.size) })}
              </p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() =>
                  setSelection({ scope: pageScope, ids: new Set() })
                }
              >
                {t("grid.clear")}
              </Button>
              <div className="ml-auto flex gap-2">
                {selectionTargets.map((target) => (
                  <Button
                    key={target}
                    type="button"
                    size="sm"
                    variant={target === "KEPT" ? "primary" : "outline"}
                    onClick={() => void review([...selected], target)}
                  >
                    {actionLabel(target)}
                  </Button>
                ))}
              </div>
            </>
          ) : (
            <p className="text-muted-foreground text-sm tabular-nums">
              {t("grid.count", { count: total })}
            </p>
          )}
        </div>

        {visible.length > 0 ? (
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
            {visible.map((image) => {
              const title = image.title || t("untitled");
              return (
                <li
                  key={image.id}
                  className={cn(HOLDER_ITEM_CLASS, "overflow-hidden")}
                >
                  <button
                    type="button"
                    aria-label={t("grid.open", { title })}
                    onClick={() => setOpenId(image.id)}
                    className="bg-muted focus-visible:ring-ring flex aspect-4/5 w-full items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-inset"
                  >
                    {image.imageUrl ? (
                      <img
                        src={image.imageUrl}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className="size-full object-contain"
                      />
                    ) : (
                      <span className="text-muted-foreground px-2 text-xs">
                        {t("imageUnavailable")}
                      </span>
                    )}
                  </button>
                  <div className="space-y-1 p-2">
                    <div className="flex items-center gap-2">
                      <Checkbox
                        checked={selected.has(image.id)}
                        onCheckedChange={(checked) =>
                          toggle(image.id, checked === true)
                        }
                        aria-label={t("grid.select", { title })}
                      />
                      {image.kind && (
                        <Badge
                          variant="outline"
                          className="min-w-0 shrink truncate"
                        >
                          {image.kind}
                        </Badge>
                      )}
                      <span className="text-muted-foreground ml-auto text-xs whitespace-nowrap tabular-nums">
                        {t("meta.priority", { priority: image.reviewPriority })}
                      </span>
                    </div>
                    {status === "REMOVED" &&
                      image.reviewedBy &&
                      image.reviewedAt && (
                        <p className="text-muted-foreground text-xs">
                          {t("grid.removedBy", {
                            name: image.reviewedBy.name,
                          })}
                          <br />
                          {formatter.dateTime(image.reviewedAt, "dateTime")}
                        </p>
                      )}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-muted-foreground py-16 text-center text-sm">
            {t("grid.empty")}
          </p>
        )}

        {(nextCursor || cursor) && (
          <nav
            aria-label={t("grid.pagination")}
            className="flex items-center justify-end gap-2 px-2 pb-1"
          >
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={cursor === null}
              onClick={goPrevious}
            >
              <ChevronLeft aria-hidden />
              {t("grid.previous")}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!nextCursor}
              onClick={goNext}
            >
              {t("grid.next")}
              <ChevronRight aria-hidden />
            </Button>
          </nav>
        )}
      </TabsContent>

      <Dialog
        open={openImage !== null}
        onOpenChange={(open) => {
          if (!open) setOpenId(null);
        }}
      >
        <DialogContent aria-describedby={undefined} className="sm:max-w-4xl">
          {openImage && (
            <div className="grid gap-4 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              <div className="bg-muted flex h-72 items-center justify-center rounded-lg p-2 md:h-[60dvh]">
                {openImage.imageUrl ? (
                  <img
                    src={openImage.imageUrl}
                    alt=""
                    className="max-h-full max-w-full object-contain"
                  />
                ) : (
                  <p className="text-muted-foreground text-sm">
                    {t("imageUnavailable")}
                  </p>
                )}
              </div>
              <div className="flex flex-col gap-4">
                <DialogHeader>
                  <DialogTitle>{openImage.title || t("untitled")}</DialogTitle>
                </DialogHeader>
                <ReferenceImageMeta image={openImage} />
                <div className="mt-auto flex flex-wrap gap-2">
                  {targetsFor(status).map((target) => (
                    <Button
                      key={target}
                      type="button"
                      variant={target === "KEPT" ? "primary" : "outline"}
                      onClick={() => void review([openImage.id], target)}
                    >
                      {actionLabel(target)}
                    </Button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Tabs>
  );
}
