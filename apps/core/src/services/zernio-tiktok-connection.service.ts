import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { zernioRequest } from "@/clients/zernio.client";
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
  return z
    .object({
      id: z.string().min(1).max(64),
      platform: z.literal(platform),
      profileId: z.literal(profileId),
      status: z.literal("awaiting_authorization"),
      authUrl: z.url({ protocol: /^https$/ }),
    })
    .parse(result);
}

const connection = z.object({
  id: z.string(),
  platform: z.string(),
  profileId: objectId,
  status: z.string(),
  accountIds: z.array(objectId),
  options: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        kind: z.string(),
        detail: z.string().nullish(),
      }),
    )
    .nullish(),
});

export type ZernioConnection = z.infer<typeof connection>;

export async function resolveZernioConnection({
  platform,
  profileId,
  zernioConnectionId,
  optionId,
}: {
  platform: "tiktok" | "linkedin";
  profileId: string;
  zernioConnectionId: string;
  optionId?: string;
}) {
  const path = `/connections/${encodeURIComponent(zernioConnectionId)}`;
  const result = connection.parse(
    optionId
      ? await zernioRequest(`${path}/complete`, {
          method: "POST",
          body: { optionIds: [optionId] },
        })
      : await zernioRequest(path),
  );
  if (
    result.id !== zernioConnectionId ||
    result.platform !== platform ||
    result.profileId !== profileId
  )
    throw conflict("Sign-in does not belong to this connection");
  return result;
}

export function connectedAccountIdOf(result: ZernioConnection): string {
  const [accountId] = result.accountIds;
  if (
    result.status !== "connected" ||
    result.accountIds.length !== 1 ||
    !accountId
  )
    throw conflict("Zernio connection is not active");
  return accountId;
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
  result: ZernioConnection,
) {
  const accountId = connectedAccountIdOf(result);
  const [entry] = await zernioProfileAccounts(profileId);
  if (
    entry?.id !== accountId ||
    entry.platform !== platform ||
    entry.status !== "connected"
  ) {
    throw conflict(
      `${platform === "tiktok" ? "TikTok" : "LinkedIn"} connection is not active`,
    );
  }
  return {
    connectedAccountId: `zernio:${entry.id}`,
    identity: {
      id: entry.platformUserId,
      handle:
        entry.username ??
        (platform === "linkedin" ? entry.displayName : null) ??
        null,
      displayName: entry.displayName ?? null,
      avatarUrl: entry.profilePicture ?? null,
      subscriptionType: null,
    },
  };
}

/** v2 deletes in a job; the profile delete is refused until its accounts are gone. */
async function deleteZernioResource(path: string, signal?: AbortSignal) {
  await zernioRequest(path, {
    method: "DELETE",
    // A fresh key: a fixed one would replay a failed job on every retry.
    idempotencyKey: randomUUID(),
    signal,
  });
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
