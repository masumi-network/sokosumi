import { AgentEntryType, Prisma } from "@sokosumi/database";
import type { RegistryEntrySpec } from "@sokosumi/masumi";
import type { Result } from "neverthrow";

import type { NetworkScope } from "@/lib/db/network-scope";

/** How long a synced spec counts as fresh before the next read. */
export const X402_SPEC_REFRESH_MS = 60 * 60 * 1000;
/** Rows read per cron tick; the rest wait for the next tick. */
export const X402_SPEC_BATCH = 50;
/** The registry caches specs up to 256 KiB; anything bigger is refused here too. */
const MAX_SPEC_BYTES = 256 * 1024;

interface SpecRegistry {
  getEntrySpec(
    agentIdentifier: string,
    options?: { signal?: AbortSignal },
  ): Promise<Result<RegistryEntrySpec | null, string>>;
}

export interface X402SpecSyncResult {
  read: number;
  stored: number;
  failed: number;
}

function storedSpec(entry: RegistryEntrySpec | null) {
  if (entry?.spec == null || entry.specValidatedAt == null) return null;
  const text = JSON.stringify(entry.spec);
  if (text.length > MAX_SPEC_BYTES) return null;
  const format = entry.specFormat;
  if (format !== "X402Manifest" && format !== "X402Discovery") return null;
  return {
    spec: entry.spec as Prisma.InputJsonValue,
    specFormat: format,
    specValidatedAt: entry.specValidatedAt,
  };
}

/**
 * Copies the registry's validated spec of each X402 agent into AgentRegistrySpec,
 * so Soko Bot lists and pays only resources the registry validated.
 *
 * Time-based, not diff-based: the registry's health loop can replace a spec
 * without moving `statusUpdatedAt`, so the registry diff never reports it.
 * A row is read again once its `syncedAt` is older than an hour. A
 * registry error keeps the last good copy and retries an hour later; a
 * missing or unusable spec clears the copy, which unlists the agent for the
 * bot.
 */
export async function syncX402Specs(
  scope: NetworkScope,
  registry: SpecRegistry,
  options: { signal?: AbortSignal; now?: Date } = {},
): Promise<X402SpecSyncResult> {
  const now = options.now ?? new Date();
  const staleBefore = new Date(now.getTime() - X402_SPEC_REFRESH_MS);
  const rows = await scope.networkDb.agent.findMany({
    where: {
      type: AgentEntryType.X402,
      OR: [
        { registrySpec: null },
        { registrySpec: { syncedAt: { lt: staleBefore } } },
      ],
    },
    select: { id: true, blockchainIdentifier: true },
    // A read row leaves this filter for an hour, so plain id order still
    // reaches every row.
    orderBy: { id: "asc" },
    take: X402_SPEC_BATCH,
  });
  const result: X402SpecSyncResult = { read: 0, stored: 0, failed: 0 };
  for (const row of rows) {
    if (options.signal?.aborted) break;
    result.read += 1;
    let response: Awaited<ReturnType<SpecRegistry["getEntrySpec"]>>;
    try {
      response = await registry.getEntrySpec(row.blockchainIdentifier, {
        signal: options.signal,
      });
    } catch (error) {
      // The tick's ceiling aborts an open read; the row waits for next tick.
      if (options.signal?.aborted) break;
      throw error;
    }
    if (response.isErr()) {
      // Keep the last good copy, but move the row to the back of the queue
      // so a few failing entries cannot starve the batch every tick.
      result.failed += 1;
      await scope.networkDb.agentRegistrySpec.upsert({
        where: { agentId: row.id },
        create: { agentId: row.id, syncedAt: now },
        update: { syncedAt: now },
      });
      continue;
    }
    const spec = storedSpec(response.value);
    const data = {
      spec: spec?.spec ?? Prisma.DbNull,
      specFormat: spec?.specFormat ?? null,
      specValidatedAt: spec?.specValidatedAt ?? null,
      syncedAt: now,
    };
    await scope.networkDb.agentRegistrySpec.upsert({
      where: { agentId: row.id },
      create: { agentId: row.id, ...data },
      update: data,
    });
    if (spec) result.stored += 1;
  }
  return result;
}
