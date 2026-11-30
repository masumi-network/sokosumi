import type {
  ProjectSeoWorkspace,
  RequestProjectSeoAnalysisRequest,
} from "@sokosumi/core-client";
import { type SeoMarket, seoDefaultMarket } from "./seo-analysis-market-model";
import { analysisSeoBody } from "./seo-form-model";

/** A free HTML check in a market: no keyword and no competitor, so it makes no data request. */
export function seoFreePageCheckForm(
  workspace: ProjectSeoWorkspace,
  market: SeoMarket = seoDefaultMarket(workspace),
) {
  const form = new FormData();
  form.set("kind", "page_check");
  form.set("countryCode", market.countryCode);
  form.set("languageCode", market.languageCode);
  form.append("devices", "mobile");
  form.append("devices", "desktop");
  return form;
}

/**
 * The free HTML page check a new audit starts on its own, so the first result needs no further step.
 * Null when the workspace cannot start one: the setup card then offers the check.
 */
export function seoFirstPageCheckBody(
  workspace: ProjectSeoWorkspace,
  idempotencyKey: string,
): RequestProjectSeoAnalysisRequest | null {
  try {
    return {
      ...analysisSeoBody(seoFreePageCheckForm(workspace), workspace),
      idempotencyKey,
    };
  } catch {
    return null;
  }
}

/**
 * The free HTML check of one page only, in the market of the check that found the fix: Core keys an issue by its
 * page, rule, device and market, so a check in another market cannot answer it. Core reads `pageIds` without a
 * scope, so the check names that page and no other. Null when the workspace cannot start one.
 */
export function seoPageFixCheckBody(
  workspace: ProjectSeoWorkspace,
  target: { pageId: string; countryCode: string; languageCode: string },
  idempotencyKey: string,
): RequestProjectSeoAnalysisRequest | null {
  try {
    return {
      ...analysisSeoBody(
        seoFreePageCheckForm(workspace, {
          countryCode: target.countryCode,
          languageCode: target.languageCode,
        }),
        {
          ...workspace,
          scope: { ...workspace.scope, id: null, pageIds: [target.pageId] },
        },
      ),
      idempotencyKey,
    };
  } catch {
    return null;
  }
}
