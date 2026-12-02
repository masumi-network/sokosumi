"use client";

import type { ChatCatchUpSummary } from "@sokosumi/core-client";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { isCatchUpSummaryEmpty } from "@/components/chat/signals/catch-up-summary-body";
import { fetchCatchUpSummary } from "@/components/chat/signals/fetch-catch-up-summary";
import { useOtherWorkspaceRooms } from "@/components/chat/use-other-workspace-rooms";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import { chatQueryKeys } from "@/queries/chat";
import {
  BriefingHeader,
  BriefingTopics,
  OpenLoopsList,
  QuietRooms,
} from "./catch-up-briefing";
import { CatchUpElsewhereRooms } from "./catch-up-elsewhere-rooms";
import { CatchUpEmpty } from "./catch-up-empty";
import { catchUpFirstStepsQuery } from "./catch-up-first-steps";
import { CatchUpPlaceholder } from "./catch-up-placeholder";

interface CatchUpViewProps {
  currentUserId: string;
  organizationId: string | null;
}

/**
 * The reader's "welcome back" across every room they have not muted, full
 * width: how long they were away, the gist and Mark all as read on top; then
 * what happened as topics, what waits on them first; on the side, what is
 * still open, rooms with nothing for them and their other workspaces.
 * Loaded in the browser, so the page paints at once and the written summary
 * arrives when the model has it.
 */
export function CatchUpView({
  currentUserId,
  organizationId,
}: CatchUpViewProps) {
  const t = useTranslations("App.Channels.Signals");
  const { rooms: elsewhereRooms, answered: elsewhereAnswered } =
    useOtherWorkspaceRooms({
      currentUserId,
      organizationId,
      enabled: true,
    });
  const { data, isError, refetch, isFetching } = useQuery({
    queryKey: chatQueryKeys.catchUpSummary(),
    queryFn: (): Promise<ChatCatchUpSummary> => fetchCatchUpSummary(),
    refetchOnWindowFocus: false,
    retry: false,
  });
  // Read beside the summary, not after it: an empty summary needs this answer
  // to choose its message, and asked only then it cost a second wait and a
  // second placeholder.
  // ponytail: one active-rooms read per visit even when the summary has
  // content and the answer goes unused; the roster action still runs only for
  // a reader with no room. Gate on the summary only if that read gets costly.
  const { data: firstSteps, isPending: firstStepsPending } = useQuery(
    catchUpFirstStepsQuery(currentUserId, organizationId),
  );
  const reload = () => void refetch();
  const empty = data != null && isCatchUpSummaryEmpty(data);
  // Nothing written is not "caught up" until the list beside it has answered:
  // said sooner, the claim could stand over rooms still on their way.
  const showsSummary =
    data != null && (!empty || (elsewhereAnswered && !firstStepsPending));
  const elsewhere = (
    <CatchUpElsewhereRooms
      rooms={elsewhereRooms}
      currentUserId={currentUserId}
    />
  );

  return (
    <div className="flex w-full min-w-0 flex-col gap-4 pb-4">
      <h1 className="sr-only">{t("catchUp")}</h1>
      {!showsSummary ? (
        <>
          {isError ? (
            <div className={HOLDER_CLASS}>
              <div className={cn(HOLDER_ITEM_CLASS, "p-4 md:p-5")}>
                <div className="flex flex-col items-start gap-2">
                  <p className="text-muted-foreground text-sm">{t("error")}</p>
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={isFetching}
                    onClick={reload}
                  >
                    {t("retry")}
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <CatchUpPlaceholder>
              <span className="sr-only">{t("summarizing")}</span>
            </CatchUpPlaceholder>
          )}
          {elsewhere}
        </>
      ) : empty ? (
        elsewhereRooms.length > 0 ? (
          elsewhere
        ) : (
          <CatchUpEmpty firstSteps={firstSteps} />
        )
      ) : (
        <>
          <div data-testid="catch-up-summary">
            <BriefingHeader summary={data} onChanged={reload} />
          </div>
          {/* Two columns only when both hold a group. A lone group, or groups
              on one side only, read as one full-width list instead of
              leaving the other column empty. */}
          <div
            className={cn(
              "grid items-start gap-4",
              data.topics.length > 0 &&
                (data.openLoops.length > 0 ||
                  data.quietRooms.length > 0 ||
                  elsewhereRooms.length > 0) &&
                "lg:grid-cols-[minmax(0,1fr)_minmax(18rem,24rem)]",
            )}
            data-testid="catch-up-groups"
          >
            {data.topics.length > 0 ? (
              <div className="flex min-w-0 flex-col gap-4">
                <BriefingTopics topics={data.topics} onChanged={reload} />
              </div>
            ) : null}
            <div className="flex min-w-0 flex-col gap-4">
              <OpenLoopsList items={data.openLoops} onChanged={reload} />
              <QuietRooms rooms={data.quietRooms} onChanged={reload} />
              {elsewhere}
              <p className="text-muted-foreground px-2 text-xs text-pretty">
                {t("aiNote")}
              </p>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
