import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import {
  ComposioApiError,
  ComposioConfigError,
} from "@/clients/composio.client";
import { ComposioToolError } from "@/clients/social-post-providers/tools";
import type { AdRange } from "@/lib/ads/campaigns";
import prisma from "@/lib/db/prisma";
import { managedReportingAccount } from "@/services/cmo-ad-tuning.service";
import { CmoConflictError } from "@/services/cmo-cuso.service";
import {
  listManagedCampaigns,
  resolveManagedTargeting,
} from "@/services/cmo-managed-campaign.service";
import { listProjectAdAccounts } from "@/services/project-ad-accounts.service";
import { isTestCopyProject } from "@/services/project-test-copy";
import {
  SokoBotRefusedUnsentError,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";

/**
 * Runs an ads service call. 4xx refusals happen before the provider write, or
 * as an atomic Google batch with nothing left behind, so the model may fix and
 * retry (REJECTED). 5xx and Composio failures leave the outcome unknown and
 * are never retried. Display image uploads that already wrote assets rethrow as
 * ComposioToolError so they take the unknown path too.
 */
export async function callAds<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    // 4xx: the service or Google refused the request (atomic create / one
    // change per update), so the model may fix it and retry. 5xx: outcome
    // unknown — never retry an ads write after an unclear failure.
    if (error instanceof HTTPException) {
      if (error.status >= 400 && error.status < 500)
        throw new SokoBotRefusedUnsentError(error.message, { cause: error });
      throw new SokoBotRuntimeValidationError(
        "The ads provider could not complete the request.",
        { cause: error },
      );
    }
    if (error instanceof ComposioConfigError)
      throw new SokoBotRefusedUnsentError(
        "Ads are not configured on this environment.",
      );
    if (error instanceof ComposioApiError || error instanceof ComposioToolError)
      throw new SokoBotRuntimeValidationError(
        "The ads provider could not complete the request.",
      );
    throw error;
  }
}

/** The campaign's page on the Ads page. */
export function adCampaignLink(
  projectId: string,
  accountId: string,
  campaignId: string,
): string {
  return `/ads/campaigns/${encodeURIComponent(campaignId)}?${new URLSearchParams({ projectId, accountId })}`;
}

/** The Project's ad account, or a refusal the model can fix with list_ad_accounts. */
export async function findAdAccount(
  projectId: string,
  accountId: string,
  workspaceId: string,
) {
  const account = (
    await callAds(() => listProjectAdAccounts({ projectId, workspaceId }))
  ).find((candidate) => candidate.id === accountId);
  if (!account)
    throw new SokoBotRefusedUnsentError(
      "Ad account not found in this Project; use an id from list_ad_accounts",
    );
  return account;
}

/** Core's Google rules, worded for the model: the first few issues. */
export function parseAdSpec<S extends z.ZodType>(schema: S, value: unknown) {
  const spec = schema.safeParse(value);
  if (!spec.success)
    throw new SokoBotRefusedUnsentError(
      spec.error.issues
        .slice(0, 3)
        .map(({ path, message }) => `${path.join(".")}: ${message}`)
        .join("; "),
    );
  return spec.data;
}

// listProjectAdAccounts checks the workspace boundary before the project-only
// managed lookup. It reads local rows and never asks a connected provider.
export async function cmoRuntimeAccounts(
  projectId: string,
  workspaceId: string,
) {
  const local = await callAds(() =>
    listProjectAdAccounts({ projectId, workspaceId }),
  );
  const managed = (await isTestCopyProject(projectId))
    ? null
    : await managedReportingAccount(prisma, projectId);
  return {
    managed,
    meta: local.filter((account) => account.provider === "meta_ads"),
  };
}

interface CmoAccountScope {
  projectId: string;
  workspaceId: string;
  accountId: string;
}

async function cmoGoogleAccount(scope: CmoAccountScope) {
  const { managed, meta } = await cmoRuntimeAccounts(
    scope.projectId,
    scope.workspaceId,
  );
  if (!managed || managed.id !== scope.accountId) {
    if (meta.some((account) => account.id === scope.accountId)) return null;
    throw new SokoBotRefusedUnsentError(
      "Ad account not found in this Project; use an id from list_ad_accounts",
    );
  }
  return managed;
}

export async function readCmoTargeting(
  scope: CmoAccountScope,
  location?: string,
) {
  const account = await cmoGoogleAccount(scope);
  if (!account)
    throw new SokoBotRefusedUnsentError(
      "Targeting lookup is only available for Google Ads.",
    );
  const note =
    "Managed Google Ads takes two-letter ISO language codes. A language list is unavailable.";
  if (!location) return { note };
  try {
    const { locationIds, locationType } = await resolveManagedTargeting(
      account.platformAdAccountId,
      { location },
    );
    return {
      note,
      locations: locationIds.map((id) => ({
        id,
        name: location,
        targetType: locationType,
      })),
    };
  } catch (error) {
    if (error instanceof CmoConflictError)
      throw new SokoBotRefusedUnsentError(error.message);
    throw new SokoBotRuntimeValidationError(
      "Managed Google Ads targeting is unavailable.",
      { cause: error },
    );
  }
}

export async function readCmoCampaigns(
  scope: CmoAccountScope & { range: AdRange },
) {
  const managed = await cmoGoogleAccount(scope);
  if (!managed) return null;
  try {
    const rows = await listManagedCampaigns(
      managed.platformAdAccountId,
      scope.range,
    );
    return {
      campaigns: rows.map(
        ({ providerId: _providerId, ...campaign }) => campaign,
      ),
      currency: managed.currency,
      range: scope.range,
    };
  } catch (error) {
    throw new SokoBotRuntimeValidationError(
      "Managed Google Ads results are unavailable.",
      { cause: error },
    );
  }
}
