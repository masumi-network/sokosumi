"use client";

import type { ProjectSeoAction } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { useRef } from "react";
import { toast } from "sonner";
import {
  seoFixCheckReceipt,
  seoFixCheckTarget,
} from "./seo-action-check-model";
import { seoPageFixCheckBody } from "./seo-first-check-model";
import { seoRunningCheck } from "./seo-setup-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

export type SeoActionCheckModel = Pick<
  SeoWorkspaceModel,
  "data" | "checkInFlight" | "operationKey" | "execute" | "trackFixCheck"
>;

/**
 * The free check of a fix's page, from the action's dialog. Core runs one check at a time, so the button waits while
 * any check runs, and a second press before the first request is acknowledged starts nothing. The request's key
 * stays with the dialog after an uncertain acknowledgement and leaves with the request's success, so a later check
 * of the same fix is a new one. Core sets `lastCheckResult` on the action only when a later page check read the
 * rule the fix names: a queued or a finished check alone says nothing. Starting one takes the edit right, as any
 * change to the workspace does, besides the right to run a check.
 */
export function useSeoActionCheck(
  action: ProjectSeoAction,
  model: SeoActionCheckModel,
) {
  const t = useTranslations("App.Seo");
  const target = seoFixCheckTarget(action, model.data);
  const running = seoRunningCheck(model.data);
  // A check that waits for its owner is not checking the page: it blocks a new check until the owner moves it on.
  const attention = running?.needsAttention
    ? { taskId: running.taskId, status: running.status }
    : null;
  const checking = Boolean(
    target.ok &&
      !attention &&
      running?.kind === "page_check" &&
      running.pageIds.includes(target.page.id),
  );
  const canRequest =
    model.data.availableActions.canEdit &&
    model.data.availableActions.canRequestAnalysis;
  const pressing = useRef(false);
  async function request() {
    if (pressing.current || !target.ok || !canRequest) return;
    // A check can start in another window while the dialog is open.
    if (model.checkInFlight()) return;
    pressing.current = true;
    try {
      const body = seoPageFixCheckBody(
        model.data,
        {
          pageId: target.page.id,
          countryCode: target.countryCode,
          languageCode: target.languageCode,
        },
        model.operationKey(
          JSON.stringify([
            "fix-check",
            action.observationId,
            action.id,
            target.page.id,
          ]),
        ),
      );
      if (!body) {
        toast.error(t("analysis.serviceUnavailable"));
        return;
      }
      await model.execute(
        { kind: "request_analysis", body },
        t("fixCheck.queued"),
        undefined,
        (analyses) => {
          const receipt = seoFixCheckReceipt(
            action,
            target,
            model.data,
            analyses,
          );
          if (receipt) model.trackFixCheck(receipt);
        },
      );
    } finally {
      pressing.current = false;
    }
  }
  return {
    target,
    checking,
    attention,
    blocked: Boolean(running),
    canRequest,
    request,
    result: action.lastCheckResult ?? null,
    resultAt: action.lastCheckAt ?? null,
  };
}
