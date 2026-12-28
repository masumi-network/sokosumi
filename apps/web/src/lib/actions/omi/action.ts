"use server";

import type { OmiDailySummary, OmiSyncResult } from "@sokosumi/core-client";
import { isOmiBetaUserEmail } from "@sokosumi/utils";
import { err, ok } from "neverthrow";
import { revalidatePath } from "next/cache";
import {
  type ActionResultDto,
  toActionResult,
} from "@/lib/actions/action-result";
import { getSession } from "@/lib/auth/auth.server";
import { CoreApiRequestError } from "@/lib/clients/core.client";
import { omiService } from "@/lib/services/omi.service";

export interface OmiActionError {
  code: "UNAUTHORIZED" | "FORBIDDEN" | "FAILED";
  message: string;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

async function requireOmiActionSession(): Promise<OmiActionError | null> {
  const session = await getSession();
  if (!session) {
    return { code: "UNAUTHORIZED", message: "Authentication required" };
  }
  if (!isOmiBetaUserEmail(session.user.email)) {
    return { code: "FORBIDDEN", message: "Omi beta access denied" };
  }
  return null;
}

function mapOmiError(error: unknown, fallback: string): OmiActionError {
  if (error instanceof CoreApiRequestError) {
    if (error.status === 401) {
      return { code: "UNAUTHORIZED", message: error.message };
    }
    if (error.status === 403) {
      return { code: "FORBIDDEN", message: error.message };
    }
    return { code: "FAILED", message: error.message };
  }
  return {
    code: "FAILED",
    message: error instanceof Error ? error.message : fallback,
  };
}

export async function syncOmiAction(): Promise<
  ActionResultDto<OmiSyncResult, OmiActionError>
> {
  const authError = await requireOmiActionSession();
  if (authError) {
    return toActionResult(err(authError));
  }

  try {
    const result = await omiService.sync();
    revalidatePath("/omi");
    return toActionResult(ok(result));
  } catch (error) {
    return toActionResult(
      err(mapOmiError(error, "Failed to sync Omi conversations")),
    );
  }
}

export async function refreshOmiDailySummaryAction(
  date: string,
): Promise<ActionResultDto<OmiDailySummary | null, OmiActionError>> {
  const authError = await requireOmiActionSession();
  if (authError) {
    return toActionResult(err(authError));
  }

  if (!DATE_PATTERN.test(date)) {
    return toActionResult(
      err({ code: "FAILED", message: "Invalid date format" }),
    );
  }

  try {
    const summary = await omiService.refreshDailySummary(date);
    revalidatePath("/omi");
    return toActionResult(ok(summary));
  } catch (error) {
    return toActionResult(
      err(mapOmiError(error, "Failed to refresh Omi daily summary")),
    );
  }
}
