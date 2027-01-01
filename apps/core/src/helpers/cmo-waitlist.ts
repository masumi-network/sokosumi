import { randomBytes } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { getNextMonthlyPeriodEnd } from "@sokosumi/database/helpers";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  applyPolarSubscriptionFreeMonth,
  extendPolarSubscriptionBillingPeriod,
} from "@/clients/polar.client";
import { getEnv } from "@/config/env";
import { badRequest, conflict, notFound } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import {
  ADMIN_CMO_WAITLIST_STATUSES,
  type AdminCmoWaitlistEntry,
  type AdminCmoWaitlistList,
  type AdminCmoWaitlistStatus,
} from "@/schemas/admin-cmo-waitlist.schema";

const CONFLICT_MESSAGE =
  "The CMO waitlist is being changed by another request. Try again.";

/** Oldest first, so an account with several rows always writes to the same. */
const ROW_ORDER: Prisma.TableRowOrderByWithRelationInput[] = [
  { createdAt: "asc" },
  { id: "asc" },
];

/**
 * Before the order ID in `Referral Rewarded Order ID`: the order is taken, but
 * the referrer's token is not written yet. Any later delivery writes it.
 */
const TOKEN_PENDING = "token-pending:";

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
  { name: "Referrer User ID", type: "text", options: [] as string[] },
  { name: "Referral Rewarded Order ID", type: "text", options: [] as string[] },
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
  referrerUserId: string | null;
  referralRewardedOrderId: string | null;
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
    cols: mapColumnsByName(columns),
  };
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
      referrerUserId: readStr(v, cols["Referrer User ID"]),
      referralRewardedOrderId: readStr(v, cols["Referral Rewarded Order ID"]),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  });
}

/**
 * The person's own row: the one they claimed, else an unclaimed one for their
 * verified email. A row another account claimed is never theirs.
 */
function findOwnRow(
  rows: ParsedRow[],
  userId: string,
  user: { email: string; emailVerified: boolean } | null,
): ParsedRow | undefined {
  const active = rows.filter((row) => row.status !== "archived");
  const claimed = active.find((row) => row.claimedUserId === userId);
  if (claimed || !user?.emailVerified) return claimed;
  const email = user.email.trim().toLowerCase();
  return active.find(
    (row) => !row.claimedUserId && row.email.toLowerCase() === email,
  );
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
    orderBy: ROW_ORDER,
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
  const { tableId, cols } = await loadTableAndEnsureColumns(true);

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
  const { tableId, cols } = await loadTableAndEnsureColumns(true);
  await serializableTransaction(async (tx) => {
    const row = await tx.tableRow.findFirst({
      where: { id: rowId, tableId, archivedAt: null },
      select: { id: true, values: true, createdAt: true, updatedAt: true },
    });
    if (!row) {
      throw notFound("Waitlist entry not found");
    }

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

    await tx.tableRow.update({
      where: { id: row.id },
      data: {
        values: nextValues as Prisma.InputJsonObject,
        version: { increment: 1 },
      },
    });
  }, CONFLICT_MESSAGE);

  const fullList = await listAdminCmoWaitlist();
  const updated = fullList.entries.find((e) => e.id === rowId);
  if (!updated) {
    throw notFound("Updated waitlist entry not found");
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

  const { tableId, cols } = await loadTableAndEnsureColumns(true);
  const rows = await prisma.tableRow.findMany({
    where: { tableId, archivedAt: null },
    select: { id: true, values: true, createdAt: true, updatedAt: true },
    orderBy: ROW_ORDER,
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

  let email: string | undefined;
  if (cols.Email && !match.email) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    email = user?.email?.trim().toLowerCase();
  }

  return prisma.$transaction(async (tx) => {
    // Lock the row and read it again: another account may have claimed it, or an
    // admin may have replaced the link.
    await tx.$queryRaw`SELECT "id" FROM ${sharedTable("table_row")} WHERE "id" = ${match.id}::uuid FOR NO KEY UPDATE`;
    const row = await tx.tableRow.findUnique({
      where: { id: match.id },
      select: { values: true, archivedAt: true },
    });
    const values = valuesObject(row?.values) as Record<
      string,
      Prisma.InputJsonValue | null
    >;
    if (
      !row ||
      row.archivedAt ||
      readStr(values, cols["VIP Token"])?.toLowerCase() !==
        token.toLowerCase() ||
      parseStatus(readStr(values, cols.Status)) === "archived"
    ) {
      throw notFound("This invitation link is not valid");
    }
    const claimedBy = readStr(values, cols["Claimed User ID"]);
    if (claimedBy === userId) {
      return { redeemed: true, alreadyClaimed: true } as const;
    }
    if (claimedBy) {
      throw conflict("This invitation link has already been used");
    }

    const nextValues = { ...values };
    if (cols["Claimed User ID"]) nextValues[cols["Claimed User ID"]] = userId;
    if (cols.Status) nextValues[cols.Status] = "registered";
    if (cols.Email && email) nextValues[cols.Email] = email;

    await tx.tableRow.update({
      where: { id: match.id },
      data: {
        values: nextValues as Prisma.InputJsonObject,
        version: { increment: 1 },
      },
    });
    return { redeemed: true, alreadyClaimed: false } as const;
  });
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
 * Checks whether an email address matches an active VIP invite row in the CMO
 * waitlist table, for pre-account registration flows (`cuso_register`).
 * Returns `false` gracefully when the table does not exist in local/test DBs.
 */
export async function hasCmoVipEmailAccess(rawEmail: string): Promise<boolean> {
  const email = rawEmail.trim().toLowerCase();
  if (!email) return false;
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

  const rows = await prisma.tableRow.findMany({
    where: { tableId: table.id, archivedAt: null },
    select: { id: true, values: true, createdAt: true, updatedAt: true },
  });
  const parsed = parseRows(rows, cols);

  return parsed.some(
    (row) =>
      row.status !== "archived" &&
      row.email.toLowerCase() === email &&
      (row.status === "vip_invited" ||
        (row.status === "registered" && Boolean(row.vipToken))),
  );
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

export interface CmoReferralSummary {
  referralCode: string;
  shareUrl: string;
  referralsCount: number;
  rewardedCount: number;
}

function buildReferralShareUrl(referralCode: string): string {
  const origin = getEnv().CMO_WEBSITE_BASE_URL.replace(/\/+$/, "");
  return `${origin}/pricing?ref=${encodeURIComponent(referralCode)}`;
}

/**
 * Returns (or provisions) the signed-in CMO user's personal referral link and
 * counts how many friends signed up and earned a free month.
 */
export async function getOrCreateCmoReferral(
  userId: string,
): Promise<CmoReferralSummary> {
  const { tableId, cols } = await loadTableAndEnsureColumns(true);
  const select = { id: true, values: true, createdAt: true, updatedAt: true };
  const where = { tableId, archivedAt: null };
  let parsed = parseRows(
    await prisma.tableRow.findMany({ where, select, orderBy: ROW_ORDER }),
    cols,
  );
  let referralCode = findOwnRow(parsed, userId, null)?.referralCode;

  // Only the first read writes. It reads again inside the transaction, so
  // parallel first reads share one row and a claim made meanwhile is kept.
  if (!referralCode) {
    ({ parsed, referralCode } = await serializableTransaction(async (tx) => {
      const rows = await tx.tableRow.findMany({
        where,
        select,
        orderBy: ROW_ORDER,
      });
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { email: true, emailVerified: true, name: true },
      });
      const parsed = parseRows(rows, cols);
      const ownRow = findOwnRow(parsed, userId, user);
      if (!ownRow) {
        const referralCode = `cmo_${generateShortCode(5, 8)}`;
        const values: Record<string, Prisma.InputJsonValue> = {};
        if (cols.Email && user?.email) {
          values[cols.Email] = user.email.trim().toLowerCase();
        }
        if (cols.Name && user?.name) values[cols.Name] = user.name.trim();
        if (cols.Status) values[cols.Status] = "registered";
        if (cols["Referral Code"]) values[cols["Referral Code"]] = referralCode;
        if (cols["Claimed User ID"]) values[cols["Claimed User ID"]] = userId;
        await tx.tableRow.create({
          data: { tableId, values },
        });
        return { parsed, referralCode };
      }
      if (ownRow.claimedUserId === userId && ownRow.referralCode) {
        return { parsed, referralCode: ownRow.referralCode };
      }
      const referralCode =
        ownRow.referralCode ?? `cmo_${generateShortCode(5, 8)}`;
      const rawRow = rows.find((r) => r.id === ownRow.id);
      const nextValues: Record<string, Prisma.InputJsonValue | null> = {
        ...(valuesObject(rawRow?.values) as Record<
          string,
          Prisma.InputJsonValue | null
        >),
      };
      if (cols["Referral Code"]) {
        nextValues[cols["Referral Code"]] = referralCode;
      }
      if (cols["Claimed User ID"]) {
        nextValues[cols["Claimed User ID"]] = userId;
      }
      await tx.tableRow.update({
        where: { id: ownRow.id },
        data: {
          values: nextValues as Prisma.InputJsonObject,
          version: { increment: 1 },
        },
      });
      return { parsed, referralCode };
    }, CONFLICT_MESSAGE));
  }

  const codeLower = referralCode.toLowerCase();
  const referred = parsed.filter(
    (row) =>
      row.status !== "archived" &&
      row.claimedUserId !== userId &&
      (row.referrerUserId === userId ||
        row.referredBy?.toLowerCase() === codeLower),
  );
  const rewardedCount = referred.filter((row) =>
    Boolean(row.referralRewardedOrderId),
  ).length;

  return {
    referralCode,
    shareUrl: buildReferralShareUrl(referralCode),
    referralsCount: referred.length,
    rewardedCount,
  };
}

/**
 * Claims an in-app referral code for a signed-in recipient so they immediately
 * skip the waitlist and qualify for a free first month, and links their account
 * to the referrer so the referrer automatically receives a free month when the
 * recipient subscribes.
 */
export async function claimCmoReferral(
  userId: string,
  rawCode: string,
): Promise<{ claimed: true; alreadyClaimed: boolean }> {
  const code = rawCode.trim();
  if (!code) {
    throw badRequest("Missing referral code");
  }

  const { tableId, cols } = await loadTableAndEnsureColumns(true);
  return serializableTransaction(async (tx) => {
    const rows = await tx.tableRow.findMany({
      where: { tableId, archivedAt: null },
      select: { id: true, values: true, createdAt: true, updatedAt: true },
      orderBy: ROW_ORDER,
    });
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { email: true, emailVerified: true, name: true },
    });
    const parsed = parseRows(rows, cols);
    const referrerRow = parsed.find(
      (row) =>
        row.status !== "archived" &&
        row.referralCode &&
        row.referralCode.toLowerCase() === code.toLowerCase(),
    );
    if (!referrerRow) {
      throw notFound("This referral link is not valid");
    }

    const normalizedEmail = user?.email
      ? user.email.trim().toLowerCase()
      : null;
    if (
      referrerRow.claimedUserId === userId ||
      (normalizedEmail &&
        referrerRow.email &&
        referrerRow.email.toLowerCase() === normalizedEmail)
    ) {
      throw conflict("You cannot use your own referral link");
    }

    // Accounts from before this ran in a transaction can hold several rows.
    if (
      parsed.some(
        (row) =>
          row.status !== "archived" &&
          row.claimedUserId === userId &&
          row.referrerUserId,
      )
    ) {
      return { claimed: true, alreadyClaimed: true } as const;
    }
    const existingOwn = findOwnRow(parsed, userId, user);

    // Resolve the referrer's user ID either directly from Claimed User ID or by email.
    let referrerUserId = referrerRow.claimedUserId;
    if (!referrerUserId && referrerRow.email) {
      const referrerUser = await tx.user.findUnique({
        where: { email: referrerRow.email.toLowerCase() },
        select: { id: true },
      });
      referrerUserId = referrerUser?.id ?? null;
    }

    if (existingOwn) {
      const rawRow = rows.find((r) => r.id === existingOwn.id);
      const nextValues: Record<string, Prisma.InputJsonValue | null> = {
        ...(valuesObject(rawRow?.values) as Record<
          string,
          Prisma.InputJsonValue | null
        >),
      };
      if (cols["Claimed User ID"]) nextValues[cols["Claimed User ID"]] = userId;
      if (cols.Status) nextValues[cols.Status] = "registered";
      if (cols["Referred By"]) {
        nextValues[cols["Referred By"]] = referrerRow.referralCode;
      }
      if (cols["Referrer User ID"] && referrerUserId) {
        nextValues[cols["Referrer User ID"]] = referrerUserId;
      }
      if (cols["VIP Token"] && !existingOwn.vipToken) {
        nextValues[cols["VIP Token"]] = generateVipToken();
      }
      await tx.tableRow.update({
        where: { id: existingOwn.id },
        data: {
          values: nextValues as Prisma.InputJsonObject,
          version: { increment: 1 },
        },
      });
    } else {
      const values: Record<string, Prisma.InputJsonValue> = {};
      if (cols.Email && normalizedEmail) values[cols.Email] = normalizedEmail;
      if (cols.Name && user?.name) values[cols.Name] = user.name.trim();
      if (cols.Status) values[cols.Status] = "registered";
      if (cols["Referral Code"]) {
        values[cols["Referral Code"]] = `cmo_${generateShortCode(5, 8)}`;
      }
      if (cols["Referred By"] && referrerRow.referralCode) {
        values[cols["Referred By"]] = referrerRow.referralCode;
      }
      if (cols["Referrer User ID"] && referrerUserId) {
        values[cols["Referrer User ID"]] = referrerUserId;
      }
      if (cols["Claimed User ID"]) values[cols["Claimed User ID"]] = userId;
      if (cols["VIP Token"]) values[cols["VIP Token"]] = generateVipToken();
      await tx.tableRow.create({
        data: { tableId, values },
      });
    }

    return { claimed: true, alreadyClaimed: false } as const;
  }, CONFLICT_MESSAGE);
}

/**
 * Rewards the referrer with 1 free month when their referred recipient creates
 * their first paid CMO subscription (`order.paid` with `subscription_create`).
 * Idempotent per recipient row via `Referral Rewarded Order ID`.
 */
export async function rewardCmoReferrerForPaidOrder(input: {
  recipientUserId: string;
  polarOrderId: string;
}): Promise<{
  rewarded: boolean;
  method?: "discount" | "period_extension" | "signup_credit";
}> {
  if (!prisma.dataTable?.findUnique || !prisma.tableRow?.findMany) {
    return { rewarded: false };
  }
  const tableId = getEnv().CMO_WAITLIST_TABLE_ID;
  const table = await prisma.dataTable
    .findUnique({
      where: { id: tableId },
      include: { columns: { orderBy: { position: "asc" } } },
    })
    .catch(() => null);
  if (!table || table.archivedAt) return { rewarded: false };

  const cols = mapColumnsByName(table.columns);
  if (
    !cols["Claimed User ID"] ||
    !cols["Referrer User ID"] ||
    !cols["Referral Rewarded Order ID"]
  ) {
    return { rewarded: false };
  }

  const rewardColumn = cols["Referral Rewarded Order ID"];
  const readRows = (tx: Prisma.TransactionClient) =>
    tx.tableRow.findMany({
      where: { tableId: table.id, archivedAt: null },
      select: { id: true, values: true, createdAt: true, updatedAt: true },
      orderBy: ROW_ORDER,
    });
  const setValue = (
    tx: Prisma.TransactionClient,
    row: { id: string; values: unknown } | undefined,
    columnId: string,
    value: string,
  ) =>
    row &&
    tx.tableRow.update({
      where: { id: row.id },
      data: {
        values: {
          ...valuesObject(row.values),
          [columnId]: value,
        } as Prisma.InputJsonObject,
        version: { increment: 1 },
      },
    });

  // Take the order first, so webhook retries cannot double-grant.
  const taken = await serializableTransaction(async (tx) => {
    const rows = await readRows(tx);
    const recipientRows = parseRows(rows, cols).filter(
      (row) => row.claimedUserId === input.recipientUserId,
    );
    const pending = recipientRows.find((row) =>
      row.referralRewardedOrderId?.startsWith(TOKEN_PENDING),
    );
    if (pending) return { rowId: pending.id, activeSub: null };
    // Once per recipient, also when they hold several rows.
    if (recipientRows.some((row) => row.referralRewardedOrderId)) return null;
    const recipientRow = recipientRows.find(
      (row) =>
        row.status !== "archived" &&
        row.referrerUserId &&
        row.referrerUserId !== input.recipientUserId,
    );
    if (!recipientRow?.referrerUserId) return null;

    // Find the referrer's active CMO Polar subscription across their organizations.
    const memberships = await tx.member.findMany({
      where: { userId: recipientRow.referrerUserId },
      select: { organizationId: true },
    });
    const orgIds = memberships.map((m) => m.organizationId);
    const activeSub =
      orgIds.length > 0
        ? await tx.polarSubscription.findFirst({
            where: {
              organizationId: { in: orgIds },
              endedAt: null,
            },
            orderBy: { createdAt: "desc" },
            select: {
              polarSubscriptionId: true,
              interval: true,
              currentPeriodEnd: true,
            },
          })
        : null;
    await setValue(
      tx,
      rows.find((r) => r.id === recipientRow.id),
      rewardColumn,
      `${activeSub ? "" : TOKEN_PENDING}${input.polarOrderId}`,
    );
    return { rowId: recipientRow.id, activeSub };
  }, CONFLICT_MESSAGE);
  if (!taken) return { rewarded: false };
  const { rowId, activeSub } = taken;

  if (activeSub) {
    const discountId = getEnv().CMO_VIP_FREE_MONTH_DISCOUNT_ID;
    if (activeSub.interval === "month" && discountId) {
      const applied = await applyPolarSubscriptionFreeMonth(
        activeSub.polarSubscriptionId,
        discountId,
      ).catch(() => false);
      if (applied) {
        return { rewarded: true, method: "discount" };
      }
    }
    const baseEnd =
      activeSub.currentPeriodEnd > new Date()
        ? activeSub.currentPeriodEnd
        : new Date();
    const extended = await extendPolarSubscriptionBillingPeriod(
      activeSub.polarSubscriptionId,
      getNextMonthlyPeriodEnd(baseEnd, baseEnd),
    ).catch(() => false);
    if (extended) {
      return { rewarded: true, method: "period_extension" };
    }
    // Polar granted nothing: a later delivery may now write the token, and
    // never calls Polar again.
    // shortcut: if this write fails too, the order stays taken without a
    // reward; keep the Polar answer elsewhere if that is ever seen.
    await serializableTransaction(
      async (tx) =>
        setValue(
          tx,
          (await readRows(tx)).find((r) => r.id === rowId),
          rewardColumn,
          `${TOKEN_PENDING}${input.polarOrderId}`,
        ),
      CONFLICT_MESSAGE,
    );
  }

  // Referrer has no active paid subscription yet: ensure their row qualifies
  // for a free first month when they subscribe.
  const granted = await serializableTransaction(async (tx) => {
    const rows = await readRows(tx);
    const parsed = parseRows(rows, cols);
    const recipientRow = parsed.find((row) => row.id === rowId);
    const marker = recipientRow?.referralRewardedOrderId;
    if (!marker?.startsWith(TOKEN_PENDING)) return false;
    await setValue(
      tx,
      rows.find((r) => r.id === rowId),
      rewardColumn,
      marker.slice(TOKEN_PENDING.length),
    );
    const referrerRow = parsed.find(
      (row) =>
        row.status !== "archived" &&
        row.claimedUserId === recipientRow?.referrerUserId,
    );
    if (referrerRow && cols["VIP Token"] && !referrerRow.vipToken) {
      await setValue(
        tx,
        rows.find((r) => r.id === referrerRow.id),
        cols["VIP Token"],
        generateVipToken(),
      );
    }
    return true;
  }, CONFLICT_MESSAGE);
  return granted
    ? { rewarded: true, method: "signup_credit" }
    : { rewarded: false };
}
