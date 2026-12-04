import { randomBytes } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { waitUntil } from "@vercel/functions";
import { getEnv } from "@/config/env";
import { badRequest, conflict, notFound } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import {
  ADMIN_CMO_WAITLIST_STATUSES,
  type AdminCmoWaitlistEntry,
  type AdminCmoWaitlistList,
  type AdminCmoWaitlistStatus,
} from "@/schemas/admin-cmo-waitlist.schema";
import { emitProjectEmailEvent } from "@/services/email-events.service";

const SHARE_X_BOOST = 50;
const REFERRAL_BOOST = 25;

const CUSO_CARD_BOOSTS: Record<string, number> = {
  walking: 10,
  friendly: 10,
  newsletter: 10,
  carousel: 10,
  "seo-miner": 10,
  pointing: 15,
  researching: 15,
  watching: 15,
  podcast: 15,
  idea: 20,
  thinking: 20,
  confused: 20,
  correct: 30,
  "growth-chef": 30,
  angry: 40,
  "golden-cmo": 40,
};

const CANONICAL_COLUMNS = [
  { name: "Email", type: "email", options: [] as string[] },
  { name: "URL", type: "url", options: [] as string[] },
  { name: "Name", type: "text", options: [] as string[] },
  {
    name: "Status",
    type: "single_select",
    options: [...ADMIN_CMO_WAITLIST_STATUSES],
  },
  { name: "Referral Code", type: "text", options: [] as string[] },
  { name: "Referred By", type: "text", options: [] as string[] },
  { name: "Cuso Card", type: "text", options: [] as string[] },
  { name: "Shared on X", type: "checkbox", options: [] as string[] },
  { name: "Bonus Spots", type: "number", options: [] as string[] },
  { name: "VIP Token", type: "text", options: [] as string[] },
  { name: "Invited By", type: "text", options: [] as string[] },
  { name: "Inviter Role", type: "text", options: [] as string[] },
  { name: "Inviter Avatar", type: "text", options: [] as string[] },
  { name: "VIP Note", type: "text", options: [] as string[] },
  { name: "Claimed User ID", type: "text", options: [] as string[] },
] as const;

const DOMAIN_RE =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/i;

function normalizeWebsiteInput(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed.replace(/^\/+/, "")}`;
  try {
    const parsed = new URL(candidate);
    if (
      parsed.username ||
      parsed.password ||
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      !DOMAIN_RE.test(parsed.hostname)
    ) {
      throw badRequest("Enter a valid website URL");
    }
    return parsed.href;
  } catch (err) {
    if (err instanceof Error && err.name === "HTTPException") throw err;
    throw badRequest("Enter a valid website URL");
  }
}

function generateShortCode(bytes = 5, length = 8): string {
  return randomBytes(bytes).toString("hex").slice(0, length);
}

function generateVipToken(): string {
  return `vip_${randomBytes(9).toString("hex")}`;
}

function valuesObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function readStr(
  values: Record<string, unknown>,
  colId: string | undefined,
): string | null {
  if (!colId) return null;
  const v = values[colId];
  if (typeof v !== "string") return null;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readBool(
  values: Record<string, unknown>,
  colId: string | undefined,
): boolean {
  if (!colId) return false;
  const v = values[colId];
  return v === true || v === "true";
}

function readInt(
  values: Record<string, unknown>,
  colId: string | undefined,
): number {
  if (!colId) return 0;
  const v = values[colId];
  return typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : 0;
}

function parseStatus(raw: string | null): AdminCmoWaitlistStatus {
  const lowered = raw?.toLowerCase() ?? "";
  if ((ADMIN_CMO_WAITLIST_STATUSES as readonly string[]).includes(lowered)) {
    return lowered as AdminCmoWaitlistStatus;
  }
  return "waitlist";
}

function buildUrls(
  baseUrl: string,
  referralCode: string | null,
  vipToken: string | null,
) {
  const origin = baseUrl.replace(/\/+$/, "");
  return {
    referralUrl: referralCode
      ? `${origin}/?ref=${encodeURIComponent(referralCode)}`
      : null,
    vipInviteUrl: vipToken
      ? `${origin}/invite/?token=${encodeURIComponent(vipToken)}`
      : null,
  };
}

interface ParsedRow {
  id: string;
  email: string;
  name: string | null;
  website: string | null;
  status: AdminCmoWaitlistStatus;
  referralCode: string | null;
  referredBy: string | null;
  cusoCard: string | null;
  sharedOnX: boolean;
  bonusSpots: number;
  vipToken: string | null;
  invitedBy: string | null;
  inviterRole: string | null;
  inviterAvatar: string | null;
  vipNote: string | null;
  claimedUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function mapColumnsByName(
  columns: Array<{ id: string; name: string }>,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const col of columns) {
    map[col.name] = col.id;
  }
  return map;
}

async function loadTableAndEnsureColumns(ensureMissing: boolean) {
  const tableId = getEnv().CMO_WAITLIST_TABLE_ID;
  const table = await prisma.dataTable.findUnique({
    where: { id: tableId },
    include: { columns: { orderBy: { position: "asc" } } },
  });
  if (!table || table.archivedAt) {
    throw notFound(
      `CMO waitlist table (${tableId}) was not found in Sokosumi Files`,
    );
  }

  let columns = table.columns;
  const existingNames = new Set(columns.map((c) => c.name));
  const missing = CANONICAL_COLUMNS.filter((c) => !existingNames.has(c.name));

  if (ensureMissing && missing.length > 0) {
    const startPos = columns.length;
    await prisma.$transaction(async (tx) => {
      for (const [offset, spec] of missing.entries()) {
        await tx.tableColumn.create({
          data: {
            tableId: table.id,
            name: spec.name,
            description: "",
            type: spec.type,
            options: spec.options,
            position: startPos + offset,
          },
        });
      }
      await tx.dataTable.update({
        where: { id: table.id },
        data: { version: { increment: 1 } },
      });
    });

    columns = await prisma.tableColumn.findMany({
      where: { tableId: table.id },
      orderBy: { position: "asc" },
    });
  }

  return {
    tableId: table.id,
    projectId: table.projectId ?? null,
    workspaceId: table.workspaceId ?? null,
    cols: mapColumnsByName(columns),
  };
}

function fireWaitlistEmailEvent(params: {
  projectId: string | null;
  workspaceId: string | null;
  event: string;
  email: string | null | undefined;
  name?: string | null;
  idempotencyKey: string;
  data: Record<string, unknown>;
}): void {
  const email = params.email?.trim().toLowerCase();
  if (!params.projectId || !params.workspaceId || !email) return;
  const scope = {
    projectId: params.projectId,
    workspaceId: params.workspaceId,
  };
  waitUntil(
    emitProjectEmailEvent(scope, {
      event: params.event,
      email,
      ...(params.name ? { name: params.name } : {}),
      idempotencyKey: params.idempotencyKey,
      data: params.data,
      dispatchImmediately: true,
    }).catch(() => undefined),
  );
}

function parseRows(
  rows: Array<{
    id: string;
    values: unknown;
    createdAt: Date;
    updatedAt: Date;
  }>,
  cols: Record<string, string>,
): ParsedRow[] {
  return rows.map((row) => {
    const v = valuesObject(row.values);
    return {
      id: row.id,
      email: readStr(v, cols.Email) ?? "",
      name: readStr(v, cols.Name),
      website: readStr(v, cols.URL),
      status: parseStatus(readStr(v, cols.Status)),
      referralCode: readStr(v, cols["Referral Code"]),
      referredBy: readStr(v, cols["Referred By"]),
      cusoCard: readStr(v, cols["Cuso Card"]),
      sharedOnX: readBool(v, cols["Shared on X"]),
      bonusSpots: readInt(v, cols["Bonus Spots"]),
      vipToken: readStr(v, cols["VIP Token"]),
      invitedBy: readStr(v, cols["Invited By"]),
      inviterRole: readStr(v, cols["Inviter Role"]),
      inviterAvatar: readStr(v, cols["Inviter Avatar"]),
      vipNote: readStr(v, cols["VIP Note"]),
      claimedUserId: readStr(v, cols["Claimed User ID"]),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  });
}

function buildRankedList(
  tableId: string,
  parsedRows: ParsedRow[],
): AdminCmoWaitlistList {
  const baseUrl = getEnv().CMO_WEBSITE_BASE_URL;

  const referralCounts = new Map<string, number>();
  let totalReferrals = 0;
  for (const row of parsedRows) {
    if (row.referredBy) {
      const key = row.referredBy.toLowerCase();
      referralCounts.set(key, (referralCounts.get(key) ?? 0) + 1);
      totalReferrals++;
    }
  }

  const waitlistOrdered = parsedRows
    .filter((row) => row.status === "waitlist")
    .sort((a, b) => {
      const diff = a.createdAt.getTime() - b.createdAt.getTime();
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });

  const scoredWaitlist = waitlistOrdered.map((row, idx) => {
    const referralCount = row.referralCode
      ? (referralCounts.get(row.referralCode.toLowerCase()) ?? 0)
      : 0;
    const cardBoost = row.cusoCard ? (CUSO_CARD_BOOSTS[row.cusoCard] ?? 0) : 0;
    const xBoost = row.sharedOnX ? SHARE_X_BOOST : 0;
    const totalBoost =
      cardBoost + xBoost + referralCount * REFERRAL_BOOST + row.bonusSpots;
    const joinOrder = idx + 1;
    return {
      id: row.id,
      joinOrder,
      effectiveScore: joinOrder - totalBoost,
    };
  });

  scoredWaitlist.sort((a, b) =>
    a.effectiveScore !== b.effectiveScore
      ? a.effectiveScore - b.effectiveScore
      : a.joinOrder - b.joinOrder,
  );

  const positionById = new Map<string, number>();
  scoredWaitlist.forEach((item, idx) => {
    positionById.set(item.id, idx + 1);
  });

  const entries: AdminCmoWaitlistEntry[] = parsedRows.map((row) => {
    const referralCount = row.referralCode
      ? (referralCounts.get(row.referralCode.toLowerCase()) ?? 0)
      : 0;
    const cardBoost = row.cusoCard ? (CUSO_CARD_BOOSTS[row.cusoCard] ?? 0) : 0;
    const xBoost = row.sharedOnX ? SHARE_X_BOOST : 0;
    const totalBoost =
      cardBoost + xBoost + referralCount * REFERRAL_BOOST + row.bonusSpots;
    const urls = buildUrls(baseUrl, row.referralCode, row.vipToken);

    return {
      id: row.id,
      email: row.email,
      name: row.name,
      website: row.website,
      status: row.status,
      position: positionById.get(row.id) ?? null,
      referralCode: row.referralCode,
      referredBy: row.referredBy,
      referralCount,
      cusoCard: row.cusoCard,
      sharedOnX: row.sharedOnX,
      bonusSpots: row.bonusSpots,
      totalBoost,
      vipToken: row.vipToken,
      vipInviteUrl: urls.vipInviteUrl,
      referralUrl: urls.referralUrl,
      invitedBy: row.invitedBy,
      inviterRole: row.inviterRole,
      inviterAvatar: row.inviterAvatar,
      vipNote: row.vipNote,
      claimedUserId: row.claimedUserId,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });

  // Sort entries: ranked waitlist first (#1..#N), then VIP invited, then registered.
  const statusWeight: Record<AdminCmoWaitlistStatus, number> = {
    waitlist: 0,
    vip_invited: 1,
    registered: 2,
    archived: 3,
  };
  entries.sort((a, b) => {
    const wDiff = statusWeight[a.status] - statusWeight[b.status];
    if (wDiff !== 0) return wDiff;
    if (a.position !== null && b.position !== null) {
      return a.position - b.position;
    }
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });

  return {
    tableId,
    summary: {
      total: entries.length,
      waitlistCount: entries.filter((e) => e.status === "waitlist").length,
      vipInvitedCount: entries.filter((e) => e.status === "vip_invited").length,
      registeredCount: entries.filter((e) => e.status === "registered").length,
      totalReferrals,
      cardsDrawnCount: entries.filter((e) => e.cusoCard !== null).length,
      xSharedCount: entries.filter((e) => e.sharedOnX).length,
    },
    entries,
  };
}

export async function listAdminCmoWaitlist(): Promise<AdminCmoWaitlistList> {
  const { tableId, cols } = await loadTableAndEnsureColumns(false);
  const rows = await prisma.tableRow.findMany({
    where: { tableId, archivedAt: null },
    select: { id: true, values: true, createdAt: true, updatedAt: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return buildRankedList(tableId, parseRows(rows, cols));
}

export async function createAdminCmoWaitlistEntry(input: {
  email?: string | undefined;
  name?: string | undefined;
  website?: string | undefined;
  status: "waitlist" | "vip_invited" | "registered";
  bonusSpots: number;
  invitedBy?: string | undefined;
  inviterRole?: string | undefined;
  inviterAvatar?: string | undefined;
  vipNote?: string | undefined;
}): Promise<AdminCmoWaitlistEntry> {
  const email = input.email?.trim().toLowerCase() ?? "";
  if (input.status !== "vip_invited" && !email) {
    throw badRequest("Email is required");
  }
  const website = normalizeWebsiteInput(input.website);
  const { tableId, projectId, workspaceId, cols } =
    await loadTableAndEnsureColumns(true);

  const existingRows = await prisma.tableRow.findMany({
    where: { tableId, archivedAt: null },
    select: { id: true, values: true, createdAt: true, updatedAt: true },
  });
  const parsed = parseRows(existingRows, cols);
  if (email && parsed.some((row) => row.email.toLowerCase() === email)) {
    throw conflict("This email is already on the CMO waitlist");
  }

  const referralCode = generateShortCode();
  const vipToken = input.status === "vip_invited" ? generateVipToken() : null;

  const values: Record<string, Prisma.InputJsonValue> = {};
  if (cols.Email && email) values[cols.Email] = email;
  if (cols.URL && website) values[cols.URL] = website;
  if (cols.Name && input.name) values[cols.Name] = input.name;
  if (cols.Status) values[cols.Status] = input.status;
  if (cols["Referral Code"]) values[cols["Referral Code"]] = referralCode;
  if (cols["Bonus Spots"] && input.bonusSpots > 0) {
    values[cols["Bonus Spots"]] = input.bonusSpots;
  }
  if (cols["VIP Token"] && vipToken) values[cols["VIP Token"]] = vipToken;
  if (cols["Invited By"] && input.invitedBy) {
    values[cols["Invited By"]] = input.invitedBy;
  }
  if (cols["Inviter Role"] && input.inviterRole) {
    values[cols["Inviter Role"]] = input.inviterRole;
  }
  if (cols["Inviter Avatar"] && input.inviterAvatar) {
    values[cols["Inviter Avatar"]] = input.inviterAvatar;
  }
  if (cols["VIP Note"] && input.vipNote) {
    values[cols["VIP Note"]] = input.vipNote;
  }

  const created = await prisma.tableRow.create({
    data: { tableId, values },
    select: { id: true, values: true, createdAt: true, updatedAt: true },
  });

  const fullList = buildRankedList(
    tableId,
    parseRows([...existingRows, created], cols),
  );
  const entry = fullList.entries.find((e) => e.id === created.id);
  if (!entry) {
    throw notFound("Created waitlist entry could not be resolved");
  }
  if (entry.status === "vip_invited" && entry.email) {
    fireWaitlistEmailEvent({
      projectId,
      workspaceId,
      event: "cmo.waitlist.vip_invited",
      email: entry.email,
      name: entry.name,
      idempotencyKey: `cmo.waitlist.vip_invited:${entry.id}:${entry.vipToken ?? "initial"}`,
      data: {
        vipToken: entry.vipToken,
        vipInviteUrl: entry.vipInviteUrl,
        inviterName: entry.invitedBy,
        inviterRole: entry.inviterRole,
        vipNote: entry.vipNote,
        referralUrl: entry.referralUrl,
        referralCode: entry.referralCode,
        website: entry.website,
      },
    });
  } else if (entry.status === "waitlist" && entry.email) {
    fireWaitlistEmailEvent({
      projectId,
      workspaceId,
      event: "cmo.waitlist.joined",
      email: entry.email,
      name: entry.name,
      idempotencyKey: `cmo.waitlist.joined:${entry.id}`,
      data: {
        position: entry.position,
        referralUrl: entry.referralUrl,
        referralCode: entry.referralCode,
        website: entry.website,
      },
    });
  }
  return entry;
}

export async function updateAdminCmoWaitlistEntry(
  rowId: string,
  input: {
    name?: string | null | undefined;
    website?: string | null | undefined;
    status?: AdminCmoWaitlistStatus | undefined;
    bonusSpots?: number | undefined;
    invitedBy?: string | null | undefined;
    inviterRole?: string | null | undefined;
    inviterAvatar?: string | null | undefined;
    vipNote?: string | null | undefined;
    generateVipToken?: boolean | undefined;
  },
): Promise<AdminCmoWaitlistEntry> {
  const { tableId, projectId, workspaceId, cols } =
    await loadTableAndEnsureColumns(true);
  const row = await prisma.tableRow.findFirst({
    where: { id: rowId, tableId, archivedAt: null },
    select: { id: true, values: true, createdAt: true, updatedAt: true },
  });
  if (!row) {
    throw notFound("Waitlist entry not found");
  }

  const previousStatus = parseStatus(
    readStr(valuesObject(row.values), cols.Status),
  );
  const previousVipToken = readStr(valuesObject(row.values), cols["VIP Token"]);

  const nextValues: Record<string, Prisma.InputJsonValue | null> = {
    ...(valuesObject(row.values) as Record<
      string,
      Prisma.InputJsonValue | null
    >),
  };

  if (input.name !== undefined && cols.Name) {
    nextValues[cols.Name] = input.name || null;
  }
  if (input.website !== undefined && cols.URL) {
    nextValues[cols.URL] = normalizeWebsiteInput(input.website);
  }
  if (input.status !== undefined && cols.Status) {
    nextValues[cols.Status] = input.status;
  }
  if (input.bonusSpots !== undefined && cols["Bonus Spots"]) {
    nextValues[cols["Bonus Spots"]] = input.bonusSpots;
  }
  if (input.invitedBy !== undefined && cols["Invited By"]) {
    nextValues[cols["Invited By"]] = input.invitedBy || null;
  }
  if (input.inviterRole !== undefined && cols["Inviter Role"]) {
    nextValues[cols["Inviter Role"]] = input.inviterRole || null;
  }
  if (input.inviterAvatar !== undefined && cols["Inviter Avatar"]) {
    nextValues[cols["Inviter Avatar"]] = input.inviterAvatar || null;
  }
  if (input.vipNote !== undefined && cols["VIP Note"]) {
    nextValues[cols["VIP Note"]] = input.vipNote || null;
  }

  const currentVipToken = readStr(
    nextValues as Record<string, unknown>,
    cols["VIP Token"],
  );
  if (
    cols["VIP Token"] &&
    (input.generateVipToken ||
      (input.status === "vip_invited" && !currentVipToken))
  ) {
    nextValues[cols["VIP Token"]] = generateVipToken();
  }

  await prisma.tableRow.update({
    where: { id: row.id },
    data: {
      values: nextValues as Prisma.InputJsonObject,
      version: { increment: 1 },
    },
  });

  const fullList = await listAdminCmoWaitlist();
  const updated = fullList.entries.find((e) => e.id === row.id);
  if (!updated) {
    throw notFound("Updated waitlist entry not found");
  }
  const promotedToVip =
    updated.status === "vip_invited" &&
    (previousStatus !== "vip_invited" ||
      (updated.vipToken !== null && updated.vipToken !== previousVipToken));
  if (promotedToVip && updated.email) {
    fireWaitlistEmailEvent({
      projectId,
      workspaceId,
      event: "cmo.waitlist.vip_invited",
      email: updated.email,
      name: updated.name,
      idempotencyKey: `cmo.waitlist.vip_invited:${updated.id}:${updated.vipToken ?? "promoted"}`,
      data: {
        vipToken: updated.vipToken,
        vipInviteUrl: updated.vipInviteUrl,
        inviterName: updated.invitedBy,
        inviterRole: updated.inviterRole,
        vipNote: updated.vipNote,
        referralUrl: updated.referralUrl,
        referralCode: updated.referralCode,
        website: updated.website,
      },
    });
  }
  return updated;
}

export async function archiveAdminCmoWaitlistEntry(
  rowId: string,
): Promise<void> {
  const { tableId } = await loadTableAndEnsureColumns(false);
  const row = await prisma.tableRow.findFirst({
    where: { id: rowId, tableId, archivedAt: null },
    select: { id: true },
  });
  if (!row) {
    throw notFound("Waitlist entry not found");
  }
  await prisma.tableRow.update({
    where: { id: row.id },
    data: { archivedAt: new Date(), version: { increment: 1 } },
  });
}

/**
 * Binds a single-use VIP invite token to the signed-in user, regardless of
 * which email address or OS they signed up with. Idempotent for the same user;
 * refuses with 409 if another user already claimed the link.
 */
export async function redeemCmoVipInvite(
  userId: string,
  rawToken: string,
): Promise<{ redeemed: true; alreadyClaimed: boolean }> {
  const token = rawToken.trim();
  if (!token) {
    throw badRequest("Missing invitation token");
  }

  const { tableId, projectId, workspaceId, cols } =
    await loadTableAndEnsureColumns(true);
  const rows = await prisma.tableRow.findMany({
    where: { tableId, archivedAt: null },
    select: { id: true, values: true, createdAt: true, updatedAt: true },
  });
  const parsed = parseRows(rows, cols);
  const match = parsed.find(
    (row) => row.vipToken && row.vipToken.toLowerCase() === token.toLowerCase(),
  );
  if (!match || match.status === "archived") {
    throw notFound("This invitation link is not valid");
  }
  if (match.claimedUserId === userId) {
    return { redeemed: true, alreadyClaimed: true };
  }
  if (match.claimedUserId && match.claimedUserId !== userId) {
    throw conflict("This invitation link has already been used");
  }

  const rawRow = rows.find((r) => r.id === match.id);
  const nextValues: Record<string, Prisma.InputJsonValue | null> = {
    ...(valuesObject(rawRow?.values) as Record<
      string,
      Prisma.InputJsonValue | null
    >),
  };

  if (cols["Claimed User ID"]) {
    nextValues[cols["Claimed User ID"]] = userId;
  }
  if (cols.Status) {
    nextValues[cols.Status] = "registered";
  }
  let resolvedEmail = match.email;
  if (cols.Email && !match.email) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    if (user?.email) {
      resolvedEmail = user.email.trim().toLowerCase();
      nextValues[cols.Email] = resolvedEmail;
    }
  }

  await prisma.tableRow.update({
    where: { id: match.id },
    data: {
      values: nextValues as Prisma.InputJsonObject,
      version: { increment: 1 },
    },
  });

  if (resolvedEmail) {
    fireWaitlistEmailEvent({
      projectId,
      workspaceId,
      event: "cmo.waitlist.registered",
      email: resolvedEmail,
      name: match.name,
      idempotencyKey: `cmo.waitlist.registered:${match.id}:${userId}`,
      data: {
        userId,
        vipToken: match.vipToken,
        website: match.website,
      },
    });
  }

  return { redeemed: true, alreadyClaimed: false };
}

/**
 * Checks whether `userId` has VIP access in the Sokosumi CMO waitlist table:
 * either they redeemed a single-use VIP link (works with any email/OS), or
 * their verified email matches an active VIP invite row.
 * Returns `false` gracefully when the table does not exist in local/test DBs.
 */
export async function hasCmoVipTableAccess(userId: string): Promise<boolean> {
  if (!prisma.dataTable?.findUnique || !prisma.tableRow?.findMany) {
    return false;
  }
  const tableId = getEnv().CMO_WAITLIST_TABLE_ID;
  const table = await prisma.dataTable
    .findUnique({
      where: { id: tableId },
      include: { columns: { orderBy: { position: "asc" } } },
    })
    .catch(() => null);
  if (!table || table.archivedAt) return false;

  const cols = mapColumnsByName(table.columns);
  if (!cols["VIP Token"] && !cols["Claimed User ID"]) return false;

  const [rows, user] = await Promise.all([
    prisma.tableRow.findMany({
      where: { tableId: table.id, archivedAt: null },
      select: { id: true, values: true, createdAt: true, updatedAt: true },
    }),
    prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, emailVerified: true },
    }),
  ]);

  const verifiedEmail =
    user?.emailVerified === true ? user.email.trim().toLowerCase() : null;
  const parsed = parseRows(rows, cols);

  return parsed.some((row) => {
    if (row.status === "archived") return false;
    if (row.claimedUserId && row.claimedUserId === userId) return true;
    if (
      verifiedEmail &&
      row.email.toLowerCase() === verifiedEmail &&
      (row.status === "vip_invited" ||
        (row.status === "registered" && Boolean(row.vipToken)))
    ) {
      return true;
    }
    return false;
  });
}

/**
 * Whether this user qualifies for the automatic Polar 1-month free discount
 * (`CMO_VIP_FREE_MONTH_DISCOUNT_ID`) on their monthly CMO checkout.
 */
export async function hasCmoVipFreeMonthEligibility(
  userId: string,
): Promise<boolean> {
  if (!getEnv().CMO_VIP_FREE_MONTH_DISCOUNT_ID) return false;
  return await hasCmoVipTableAccess(userId);
}
