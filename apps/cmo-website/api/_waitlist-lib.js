// Shared Sokosumi Drive Table client & waitlist domain helpers for cmo.xyz
// serverless endpoints. Underscore prefix keeps this module private on Vercel.

const crypto = require("node:crypto");

const API = "https://api.sokosumi.com/v1";
const ORG_SLUG = "utxo";
const TABLE_ID = (
  process.env.CMO_WAITLIST_TABLE_ID || "01a111e2-9c09-7180-9552-44161a45e89d"
).trim();
const UPSTREAM_TIMEOUT_MS = 8_000;

const CTRL_RE = /[\u0000-\u001f\u007f]/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DOMAIN_RE =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/i;
const CODE_RE = /^[a-z0-9_-]{4,64}$/i;

const SHARE_X_BOOST = 50;
const REFERRAL_BOOST = 25;

const CUSO_CARDS = [
  {
    id: "walking",
    name: "Hustle Cuso",
    rarity: "COMMON",
    rarityPct: 20,
    boost: 10,
    bg: "#FF51FF",
    trait: "Always shipping across 10 channels.",
  },
  {
    id: "friendly",
    name: "Launch Cuso",
    rarity: "COMMON",
    rarityPct: 16,
    boost: 10,
    bg: "#FFD300",
    trait: "Your day-one AI CMO.",
  },
  {
    id: "pointing",
    name: "Compass Cuso",
    rarity: "UNCOMMON",
    rarityPct: 14,
    boost: 15,
    bg: "#FFC8F0",
    trait: "Points straight at what converts.",
  },
  {
    id: "researching",
    name: "Detective Cuso",
    rarity: "UNCOMMON",
    rarityPct: 12,
    boost: 15,
    bg: "#FFC8F0",
    trait: "Already read all 5 of your rivals.",
  },
  {
    id: "watching",
    name: "Radar Cuso",
    rarity: "UNCOMMON",
    rarityPct: 10,
    boost: 15,
    bg: "#FF51FF",
    trait: "Spotted a breakout trend 48h early.",
  },
  {
    id: "idea",
    name: "Lightbulb Cuso",
    rarity: "RARE",
    rarityPct: 9,
    boost: 20,
    bg: "#FFD300",
    trait: "Ships a 30-day strategy before coffee.",
  },
  {
    id: "thinking",
    name: "Strategist Cuso",
    rarity: "RARE",
    rarityPct: 7,
    boost: 20,
    bg: "#FFC8F0",
    trait: "Turns one URL into a 4-week plan.",
  },
  {
    id: "confused",
    name: "Algorithm Cuso",
    rarity: "RARE",
    rarityPct: 5,
    boost: 25,
    bg: "#FF51FF",
    trait: "Decoded why that carousel went 10x.",
  },
  {
    id: "correct",
    name: "Boss Cuso",
    rarity: "EPIC",
    rarityPct: 4,
    boost: 30,
    bg: "#FFD300",
    trait: "Zero missed posting days all quarter.",
  },
  {
    id: "angry",
    name: "Deadline Cuso",
    rarity: "MYTHIC",
    rarityPct: 3,
    boost: 35,
    bg: "#FF6400",
    trait: "Hates inconsistent LinkedIn streaks.",
  },
];

const CUSO_CARD_BY_ID = new Map(CUSO_CARDS.map((card) => [card.id, card]));

const WAITLIST_STATUSES = ["waitlist", "vip_invited", "registered", "archived"];

const CANONICAL_COLUMNS = [
  { name: "Email", type: "email", options: [] },
  { name: "URL", type: "url", options: [] },
  { name: "Name", type: "text", options: [] },
  { name: "Status", type: "single_select", options: WAITLIST_STATUSES },
  { name: "Referral Code", type: "text", options: [] },
  { name: "Referred By", type: "text", options: [] },
  { name: "Cuso Card", type: "text", options: [] },
  { name: "Shared on X", type: "checkbox", options: [] },
  { name: "Bonus Spots", type: "number", options: [] },
  { name: "VIP Token", type: "text", options: [] },
  { name: "Invited By", type: "text", options: [] },
  { name: "Inviter Role", type: "text", options: [] },
  { name: "Inviter Avatar", type: "text", options: [] },
  { name: "VIP Note", type: "text", options: [] },
  { name: "Claimed User ID", type: "text", options: [] },
];

let cachedCols = null;

function resetColumnCache() {
  cachedCols = null;
}

function parseJsonBody(req) {
  try {
    const raw = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : req.body;
    if (typeof raw === "string") return JSON.parse(raw || "{}");
    if (raw && typeof raw === "object") return raw;
    return {};
  } catch {
    return {};
  }
}

function getQueryParam(req, name) {
  if (req.query && typeof req.query[name] === "string") {
    return req.query[name].trim();
  }
  if (typeof req.url === "string") {
    try {
      const url = new URL(req.url, "https://www.cmo.xyz");
      return (url.searchParams.get(name) || "").trim();
    } catch {
      return "";
    }
  }
  return "";
}

function isValidEmail(email) {
  return Boolean(
    email && email.length <= 320 && !CTRL_RE.test(email) && EMAIL_RE.test(email),
  );
}

function normalizeWebsite(website) {
  if (!website) return "";
  if (website.length > 2048 || CTRL_RE.test(website)) return null;
  const candidate = /^https?:\/\//i.test(website)
    ? website
    : `https://${website.replace(/^\/+/, "")}`;
  let parsed = null;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  return DOMAIN_RE.test(parsed.hostname) ? parsed.href : null;
}

function normalizeCode(raw) {
  if (typeof raw !== "string") return "";
  const cleaned = raw.trim();
  return CODE_RE.test(cleaned) ? cleaned : "";
}

function generateReferralCode() {
  return crypto.randomBytes(5).toString("hex").slice(0, 8);
}

function drawWeightedCusoCard(randomFn = Math.random) {
  const total = CUSO_CARDS.reduce((sum, c) => sum + c.rarityPct, 0);
  let target = randomFn() * total;
  for (const card of CUSO_CARDS) {
    target -= card.rarityPct;
    if (target <= 0) return card;
  }
  return CUSO_CARDS[CUSO_CARDS.length - 1];
}

function getApiKey() {
  return (process.env.SOKOSUMI_API_KEY || "").trim();
}

async function soko(path, apiKey, opts = {}) {
  const res = await fetch(API + path, {
    ...opts,
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "X-Organization-Slug": ORG_SLUG,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    const err = new Error(`Sokosumi ${res.status}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

function mapColumnsByName(columns) {
  const ids = {};
  for (const c of columns || []) ids[c.name] = c.id;
  return ids;
}

async function getColumnIds(apiKey, { ensureExtended = false } = {}) {
  if (cachedCols && (!ensureExtended || cachedCols.extended)) {
    return cachedCols.ids;
  }

  const table = (await soko(`/drive/tables/${TABLE_ID}`, apiKey))?.data || {};
  const existingCols = Array.isArray(table.columns) ? table.columns : [];
  let ids = mapColumnsByName(existingCols);
  if (!ids.Email) throw new Error('Waitlist table has no "Email" column');

  const missing = CANONICAL_COLUMNS.filter((spec) => !ids[spec.name]);
  if (ensureExtended && missing.length > 0 && typeof table.version === "number") {
    const kept = existingCols.map((col) => ({
      id: col.id,
      name: col.name,
      description: col.description || "",
      type: col.type,
      options: Array.isArray(col.options) ? col.options : [],
      ...(col.width != null ? { width: col.width } : {}),
      ...(col.wrap != null ? { wrap: col.wrap } : {}),
    }));
    const appended = missing.map((spec) => ({
      name: spec.name,
      description: "",
      type: spec.type,
      options: spec.options,
    }));
    try {
      const updated = (
        await soko(`/drive/tables/${TABLE_ID}`, apiKey, {
          method: "PATCH",
          body: JSON.stringify({
            key: `ensure-waitlist-cols-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            version: table.version,
            columns: [...kept, ...appended],
          }),
        })
      )?.data;
      if (updated?.columns) {
        ids = mapColumnsByName(updated.columns);
      }
    } catch {
      // If another invocation added the columns concurrently, re-fetch once.
      const fresh = (await soko(`/drive/tables/${TABLE_ID}`, apiKey))?.data || {};
      ids = mapColumnsByName(fresh.columns || []);
    }
  }

  const hasAll = CANONICAL_COLUMNS.every((spec) => Boolean(ids[spec.name]));
  cachedCols = { ids, extended: hasAll };
  return ids;
}

async function queryAllRows(apiKey) {
  const rows = [];
  let cursor = undefined;
  for (let page = 0; page < 50; page++) {
    const body = { limit: 100, archived: false };
    if (cursor) body.cursor = cursor;
    const resp = await soko(`/drive/tables/${TABLE_ID}/query`, apiKey, {
      method: "POST",
      body: JSON.stringify(body),
    });
    const batch = Array.isArray(resp?.data) ? resp.data : [];
    rows.push(...batch);
    cursor = resp?.meta?.nextCursor || resp?.pagination?.nextCursor || null;
    if (!cursor || batch.length === 0) break;
  }
  return rows;
}

function readStr(values, colId) {
  if (!colId || !values) return "";
  const v = values[colId];
  return typeof v === "string" ? v.trim() : "";
}

function readBool(values, colId) {
  if (!colId || !values) return false;
  const v = values[colId];
  return v === true || v === "true";
}

function readNum(values, colId) {
  if (!colId || !values) return 0;
  const v = values[colId];
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function parseRow(row, cols) {
  const v = row?.values || {};
  const rawStatus = readStr(v, cols.Status).toLowerCase();
  const status = WAITLIST_STATUSES.includes(rawStatus) ? rawStatus : "waitlist";
  const cardId = readStr(v, cols["Cuso Card"]);
  const cusoCard = cardId ? CUSO_CARD_BY_ID.get(cardId) || null : null;
  return {
    id: row.id,
    version: row.version || 1,
    createdAt: row.createdAt || new Date(0).toISOString(),
    email: readStr(v, cols.Email),
    website: readStr(v, cols.URL),
    name: readStr(v, cols.Name),
    status,
    referralCode: readStr(v, cols["Referral Code"]),
    referredBy: readStr(v, cols["Referred By"]),
    cusoCardId: cusoCard ? cusoCard.id : "",
    cusoCard,
    sharedOnX: readBool(v, cols["Shared on X"]),
    bonusSpots: readNum(v, cols["Bonus Spots"]),
    vipToken: readStr(v, cols["VIP Token"]),
    invitedBy: readStr(v, cols["Invited By"]),
    inviterRole: readStr(v, cols["Inviter Role"]),
    inviterAvatar: readStr(v, cols["Inviter Avatar"]),
    vipNote: readStr(v, cols["VIP Note"]),
    claimedUserId: readStr(v, cols["Claimed User ID"]),
  };
}

/**
 * Compute deterministic 1-indexed waitlist ranks across all active waitlist rows.
 * Higher boosts (drawn Cuso card rarity + X share + referrals + manual bonus)
 * move the founder closer to #1.
 */
function rankWaitlistEntries(parsedRows) {
  const referralCounts = new Map();
  for (const row of parsedRows) {
    if (row.referredBy) {
      const key = row.referredBy.toLowerCase();
      referralCounts.set(key, (referralCounts.get(key) || 0) + 1);
    }
  }

  const waitlistRows = parsedRows
    .filter((row) => row.status === "waitlist")
    .sort((a, b) => {
      const tDiff =
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      if (tDiff !== 0) return tDiff;
      return String(a.id).localeCompare(String(b.id));
    });

  const scored = waitlistRows.map((row, idx) => {
    const referralCount = row.referralCode
      ? referralCounts.get(row.referralCode.toLowerCase()) || 0
      : 0;
    const cardBoost = row.cusoCard ? row.cusoCard.boost : 0;
    const xBoost = row.sharedOnX ? SHARE_X_BOOST : 0;
    const referralBoost = referralCount * REFERRAL_BOOST;
    // Bonus Spots column holds any extra admin boost beyond automatic boosts.
    const totalBoost = cardBoost + xBoost + referralBoost + row.bonusSpots;
    const joinOrder = idx + 1;
    const effectiveScore = joinOrder - totalBoost;
    return {
      ...row,
      joinOrder,
      referralCount,
      cardBoost,
      xBoost,
      referralBoost,
      totalBoost,
      effectiveScore,
    };
  });

  scored.sort((a, b) => {
    if (a.effectiveScore !== b.effectiveScore) {
      return a.effectiveScore - b.effectiveScore;
    }
    return a.joinOrder - b.joinOrder;
  });

  const rankedById = new Map();
  scored.forEach((entry, index) => {
    rankedById.set(entry.id, {
      ...entry,
      position: index + 1,
      totalWaitlist: scored.length,
    });
  });

  return {
    totalWaitlist: scored.length,
    rankedById,
    referralCounts,
  };
}

function buildPublicWaitlistState(entry, totalWaitlist) {
  return {
    ok: true,
    referralCode: entry.referralCode,
    status: entry.status,
    position: entry.position ?? null,
    joinOrder: entry.joinOrder ?? null,
    totalWaitlist,
    cusoCard: entry.cusoCard || null,
    sharedOnX: Boolean(entry.sharedOnX),
    referralCount: entry.referralCount || 0,
    cardBoost: entry.cardBoost || 0,
    xBoost: entry.xBoost || 0,
    referralBoost: entry.referralBoost || 0,
    totalBoost: entry.totalBoost || 0,
  };
}

function clipUpstreamError(err) {
  let rawDetail = "";
  try {
    rawDetail = err?.body ? JSON.stringify(err.body) : String(err?.message || "");
  } catch {
    rawDetail = String(err?.message || "error");
  }
  return rawDetail.length > 240 ? `${rawDetail.slice(0, 237)}...` : rawDetail;
}

module.exports = {
  API,
  ORG_SLUG,
  TABLE_ID,
  SHARE_X_BOOST,
  REFERRAL_BOOST,
  CUSO_CARDS,
  CUSO_CARD_BY_ID,
  WAITLIST_STATUSES,
  CANONICAL_COLUMNS,
  resetColumnCache,
  parseJsonBody,
  getQueryParam,
  isValidEmail,
  normalizeWebsite,
  normalizeCode,
  generateReferralCode,
  drawWeightedCusoCard,
  getApiKey,
  soko,
  getColumnIds,
  queryAllRows,
  parseRow,
  rankWaitlistEntries,
  buildPublicWaitlistState,
  clipUpstreamError,
};
