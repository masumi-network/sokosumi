import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  waitForZernioJob,
  ZernioApiError,
  zernioRequest,
} from "@/clients/zernio.client";
import { conflict } from "@/helpers/error";

const objectId = z.string().regex(/^[0-9a-f]{24}$/i);
const account = z.object({
  id: objectId,
  platform: z.string(),
  profileId: objectId,
  status: z.enum(["connected", "disconnected", "parked"]),
  platformUserId: z.string().min(1),
  username: z.string().nullish(),
  displayName: z.string().nullish(),
  profilePicture: z.string().nullish(),
});

export function zernioProofDigest(proof: string): string {
  return createHash("sha256").update(proof).digest("hex");
}

/** What CMO's return address names, carried back beside the proof. */
const RETURN_PARAMS = ["project", "from"] as const;

/**
 * `returnTo` gives the origin the network sends the person back to, at
 * `/zernio/callback`, and may name a Project (CMO's callbacks do).
 */
export async function createZernioIntent(
  returnTo: string,
  network: "TikTok" | "LinkedIn",
) {
  const attempt = randomUUID();
  const result = await zernioRequest("/profiles", {
    method: "POST",
    body: { name: `Sokosumi ${network} ${attempt}` },
    idempotencyKey: attempt,
  });
  const profileId = z.object({ id: objectId }).parse(result).id;
  const proof = randomBytes(32).toString("base64url");
  const connectionId = `zernio:${profileId}`;
  const parsedReturn = new URL(returnTo);
  const isCmoMcpCallback =
    parsedReturn.pathname === "/callbacks/social" ||
    parsedReturn.pathname === "/mcp/cmo/callbacks/social";
  const callback = isCmoMcpCallback
    ? new URL(parsedReturn.pathname, parsedReturn.origin)
    : new URL("/zernio/callback", returnTo);
  if (isCmoMcpCallback) {
    const state = parsedReturn.searchParams.get("state");
    if (state) callback.searchParams.set("state", state);
  } else {
    for (const name of RETURN_PARAMS) {
      const value = parsedReturn.searchParams.get(name);
      if (value) callback.searchParams.set(name, value);
    }
  }
  callback.searchParams.set("connection", connectionId);
  callback.searchParams.set("proof", proof);
  return {
    connectionId,
    profileId,
    callback,
    authConfigId: zernioProofDigest(proof),
  };
}

export async function getZernioAuthUrl(
  platform: "tiktok" | "linkedin",
  profileId: string,
  callback: URL,
) {
  const result = await zernioRequest("/connections", {
    method: "POST",
    body: {
      platform,
      profileId,
      redirectUrl: callback.href,
      // LinkedIn comes back awaiting a pick among the member and their Pages.
      ...(platform === "linkedin" && {
        scopes: ["posting", "analytics", "comments"],
      }),
    },
  });
  return z.object({ authUrl: z.url({ protocol: /^https$/ }) }).parse(result)
    .authUrl;
}

/** Every account on one of our profiles; each profile holds one connection. */
async function zernioProfileAccounts(profileId: string, signal?: AbortSignal) {
  const params = new URLSearchParams({ profileId, includeOverLimit: "true" });
  const { data: accounts } = z
    .object({ data: z.array(account) })
    .parse(await zernioRequest(`/accounts?${params}`, { signal }));
  if (
    accounts.length > 1 ||
    accounts.some((entry) => entry.profileId !== profileId)
  ) {
    throw conflict("Unexpected accounts on the connection profile");
  }
  return accounts;
}

/**
 * The one account a sign-in left on its profile: a TikTok creator, or a
 * LinkedIn member whose sign-in reached no Page, so Zernio kept it at once.
 */
export async function getZernioProfileIdentity(
  profileId: string,
  platform: "tiktok" | "linkedin",
) {
  const [entry] = await zernioProfileAccounts(profileId);
  if (entry?.platform !== platform || entry.status !== "connected") {
    throw conflict(
      `${platform === "tiktok" ? "TikTok" : "LinkedIn"} connection is not active`,
    );
  }
  return {
    connectedAccountId: `zernio:${entry.id}`,
    identity: {
      id: entry.platformUserId,
      handle: entry.username ?? null,
      displayName: entry.displayName ?? null,
      avatarUrl: entry.profilePicture ?? null,
      subscriptionType: null,
    },
  };
}

/** v2 deletes in a job; the profile delete is refused until its accounts are gone. */
async function deleteZernioResource(path: string, signal?: AbortSignal) {
  let job: unknown;
  try {
    job = await zernioRequest(path, {
      method: "DELETE",
      // A fresh key: a fixed one would replay a failed job on every retry.
      idempotencyKey: randomUUID(),
      signal,
    });
  } catch (error) {
    if (error instanceof ZernioApiError && error.status === 404) return;
    throw error;
  }
  await waitForZernioJob(job, signal);
}

/** Zernio requires active accounts to be disconnected before deleting their profile. */
export async function deleteZernioProfile(
  profileId: string,
  accountId?: string,
  signal?: AbortSignal,
) {
  if (accountId) {
    await deleteZernioResource(
      `/accounts/${objectId.parse(accountId)}`,
      signal,
    );
  } else {
    const entries = await zernioProfileAccounts(profileId, signal);
    for (const entry of entries) {
      await deleteZernioResource(`/accounts/${entry.id}`, signal);
    }
  }
  await deleteZernioResource(`/profiles/${objectId.parse(profileId)}`, signal);
}
