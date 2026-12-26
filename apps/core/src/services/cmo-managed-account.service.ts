import type { CmoManagedAds } from "@sokosumi/database";
import { z } from "zod";
import { zernioRequest } from "@/clients/zernio.client";
import { requireWrittenRow } from "@/helpers/prisma";
import prisma from "@/lib/db/prisma";
import { CmoConflictError, type Cuso } from "./cmo-cuso.service";
import {
  type enrollmentActionSchema,
  manageEnrollment,
} from "./cmo-managed-enrollment.service";

export async function refreshEnrollment(
  cuso: Cuso,
  account: CmoManagedAds,
  action: z.infer<typeof enrollmentActionSchema>,
) {
  const where = { id: account.id };
  let profileId = account.profileId;
  if (!profileId) {
    if (action.action !== "apply" && action.action !== "upload")
      return { status: "new" as const };
    const result = await zernioRequest("/profiles", {
      method: "POST",
      body: {
        name: `CMO Ads ${account.id}`,
        timezone: "UTC",
        externalId: `cmo-ads-${account.id}`,
      },
      idempotencyKey: account.id,
    });
    profileId = z.object({ id: z.string().min(1) }).parse(result).id;
    requireWrittenRow(
      await prisma.cmoManagedAds.update({
        where: { ...where, AND: { profileId: null } },
        data: { profileId },
      }),
    );
  }
  const state = await manageEnrollment(
    {
      projectId: cuso.projectId,
      profileId,
      website: cuso.websiteUrl,
      timeZone: "UTC",
      enrollmentId: account.enrollmentId,
      managedAccountId: account.managedAccountId,
      save: async (ids) => {
        if (
          (account.managedAccountId &&
            ids.enrollmentId !== account.enrollmentId) ||
          (account.managedAccountId &&
            ids.managedAccountId &&
            account.managedAccountId !== ids.managedAccountId) ||
          (account.platformAdAccountId &&
            ids.platformAdAccountId &&
            account.platformAdAccountId !== ids.platformAdAccountId)
        ) {
          throw new CmoConflictError(
            "This project already has a different Google Ads account.",
          );
        }
        requireWrittenRow(
          await prisma.cmoManagedAds.update({
            where: {
              ...where,
              AND: { platformAdAccountId: account.platformAdAccountId },
            },
            data: ids,
          }),
        );
      },
    },
    action,
  );
  if (state.status !== "upload" && state.status !== account.status)
    await prisma.cmoManagedAds.update({
      where,
      data: { status: state.status },
    });
  return state;
}

export async function readyManagedAccount(cuso: Cuso) {
  const where = { projectId: cuso.projectId };
  const account = await prisma.cmoManagedAds.findUnique({ where });
  if (
    !account?.platformAdAccountId ||
    account.currency !== "USD" ||
    (await refreshEnrollment(cuso, account, { action: "refresh" })).status !==
      "ready"
  )
    throw new CmoConflictError(
      "Finish Google Ads setup and business checks before launching.",
    );
  return { ...account, platformAdAccountId: account.platformAdAccountId };
}
