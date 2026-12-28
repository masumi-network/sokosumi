"use server";

import {
  type CmoSpotCheckInput,
  checkCmoProjectEvidence,
} from "@sokosumi/core-client";
import { coreForCurrentUser } from "../lib/core";

export async function runSpotCheck(projectId: string, body: CmoSpotCheckInput) {
  const core = await coreForCurrentUser();
  if (!core) return null;
  const { data } = await checkCmoProjectEvidence({
    ...core,
    path: { projectId },
    body,
  });
  return data?.data ?? null;
}
