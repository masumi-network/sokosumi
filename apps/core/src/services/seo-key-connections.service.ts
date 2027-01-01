import { createHash } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";

import { deleteProjectSocialConnectionIntent } from "@/clients/composio.client";
import { conflict, unprocessableEntity } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { captureExternalServiceError } from "@/lib/external-service-errors";
import { type SealedSecret, secretBox } from "@/lib/secret-box";
import {
  umamiSecret,
  WEB_ANALYTICS_ADAPTERS,
  WebAnalyticsError,
} from "@/lib/seo/web-analytics";
import {
  SEO_CONNECTION_PROVIDERS,
  type SeoWebAnalyticsProvider,
  seoConnectionStatusSchema,
} from "@/schemas/seo-connection.schema";
import {
  requireSeoConnectionOwner,
  type SeoConnectionOwner,
  seoConnectionKey,
} from "./seo-connections.service";
import { runWebAnalytics } from "./seo-web-analytics-run";

const box = secretBox("seo-connection-v1");
const CHANGED = "SEO connection changed. Please retry.";

/** One person's stored analytics key (ADR 0100). It stays sealed until a provider call. */
export interface SeoKeyConnection {
  connectionRevision: string;
  sealed: SealedSecret;
}

/** Opaque, and another one after each new key. Saved site choices and audits freeze it. */
export function keyConnectionVersion(connection: SeoKeyConnection) {
  return createHash("sha256")
    .update(JSON.stringify(["key", connection.connectionRevision]))
    .digest("hex");
}

/** The key itself, for the provider call alone. Never log it, return it or put it in an error. */
export function openSeoConnectionKey(connection: SeoKeyConnection) {
  return box.open(connection.sealed).catch(() => {
    // Another secret wrote it. Only a new key helps, as after a provider refusal.
    throw new WebAnalyticsError("refused", "The stored key cannot be opened");
  });
}

function keyConnectionOf(
  row: {
    id: string;
    status: string;
    revision: number;
    keyCiphertext: string | null;
    keyId: string | null;
  } | null,
): SeoKeyConnection | null {
  return row?.status === "ACTIVE" && row.keyCiphertext && row.keyId
    ? {
        connectionRevision: `native:${row.id}:${row.revision}`,
        sealed: { ciphertext: row.keyCiphertext, keyId: row.keyId },
      }
    : null;
}

export async function resolveSeoKeyConnection(
  owner: SeoConnectionOwner,
  provider: SeoWebAnalyticsProvider,
  tx: Prisma.TransactionClient = prisma,
) {
  await requireSeoConnectionOwner(owner, tx);
  return keyConnectionOf(
    await tx.seoConnection.findUnique({
      where: { workspaceId_userId_provider: seoConnectionKey(owner, provider) },
    }),
  );
}

/** Serializes a new key and a disconnect with the caller's transaction. */
export async function lockSeoKeyConnection(
  owner: SeoConnectionOwner,
  provider: SeoWebAnalyticsProvider,
  tx: Prisma.TransactionClient,
) {
  await tx.$executeRaw`
    UPDATE ${sharedTable("seo_connection")} SET "updatedAt" = "updatedAt"
    WHERE "workspaceId" = ${owner.workspaceId}::uuid AND "userId" = ${owner.userId} AND provider = ${provider}
  `;
  return resolveSeoKeyConnection(owner, provider, tx);
}

/** A local read: it never calls the provider. */
export async function getSeoKeyConnection(
  owner: SeoConnectionOwner,
  provider: SeoWebAnalyticsProvider,
) {
  await requireSeoConnectionOwner(owner);
  const row = await prisma.seoConnection.findUnique({
    where: { workspaceId_userId_provider: seoConnectionKey(owner, provider) },
  });
  const connection = keyConnectionOf(row);
  return seoConnectionStatusSchema.parse({
    provider,
    name: SEO_CONNECTION_PROVIDERS[provider].name,
    ...(connection
      ? {
          status: "connected",
          source: "native",
          connectionVersion: keyConnectionVersion(connection),
        }
      : {
          // ACTIVE without a key: Composio holds that key, from before ADR 0100.
          status:
            row?.status === "ACTIVE" || row?.status === "NEEDS_RECONNECT"
              ? "needs_reconnect"
              : "not_connected",
          source: "none",
        }),
  });
}

/** Checks the key with its provider, then stores it encrypted. A failed check changes nothing. */
export async function saveSeoConnectionKey(
  owner: SeoConnectionOwner,
  provider: SeoWebAnalyticsProvider,
  input: { key: string; address?: string },
) {
  await requireSeoConnectionOwner(owner);
  // The address is sealed with the key, so neither can change without the other.
  const secret =
    provider === "umami"
      ? umamiSecret(input.address ?? "", input.key)
      : input.address === undefined
        ? input.key
        : null;
  if (!secret)
    throw unprocessableEntity(
      provider === "umami"
        ? "Enter the https address of the Umami installation."
        : "This provider takes no address.",
    );
  const id = seoConnectionKey(owner, provider);
  const where = { workspaceId_userId_provider: id };
  const before = await prisma.seoConnection.findUnique({
    where,
    select: { revision: true },
  });
  await runWebAnalytics(provider, () =>
    WEB_ANALYTICS_ADAPTERS[provider].sites(secret),
  );
  const sealed = await box.seal(secret);
  const superseded = await serializableTransaction(async (tx) => {
    // Account deletion locks the person first. Without this lock a key saved
    // during it would outlive the account: no relation leads to this row.
    const people = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM ${sharedTable("user")}
      WHERE "id" = ${owner.userId}
      FOR KEY SHARE
    `;
    if (!people.length) throw conflict(CHANGED);
    await requireSeoConnectionOwner(owner, tx);
    const current = await tx.seoConnection.findUnique({
      where,
      select: { revision: true, composioAccountId: true },
    });
    // A disconnect or another key during the check wins.
    if (current?.revision !== before?.revision) throw conflict(CHANGED);
    const data = {
      status: "ACTIVE",
      keyCiphertext: sealed.ciphertext,
      keyId: sealed.keyId,
      connectedAt: new Date(),
      composioAccountId: null,
      entityId: null,
      authConfigId: null,
    };
    await tx.seoConnection.upsert({
      where,
      create: { ...id, revision: 1, ...data },
      update: { revision: { increment: 1 }, ...data },
    });
    return current?.composioAccountId;
  }, CHANGED);
  // The key Composio held for this source before ADR 0100.
  if (superseded)
    await deleteProjectSocialConnectionIntent({
      connectedAccountId: superseded,
    }).catch((error) => {
      captureExternalServiceError(error, {
        label: "seo_connection_replaced_cleanup",
      });
    });
  return getSeoKeyConnection(owner, provider);
}
