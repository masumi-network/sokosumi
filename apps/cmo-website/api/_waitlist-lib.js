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
    number: "01/16",
    name: "Coffee-Run Cuso",
    rarity: "COMMON",
    rarityPct: 10,
    boost: 2,
    role: "OPS",
    bg: "#FFFBF2",
    art: "/assets/cuso/cards/walking.jpg",
    move: "Morning Standup Sprint",
    trait: "Publishes 3 posts before the founder wakes up.",
    stats: { reach: 62, hooks: 58, roas: 55, chaos: 68 },
  },
  {
    id: "friendly",
    number: "02/16",
    name: "Day-One Cuso",
    rarity: "COMMON",
    rarityPct: 10,
    boost: 2,
    role: "LAUNCH",
    bg: "#FFFBF2",
    art: "/assets/cuso/cards/friendly.jpg",
    move: "Soft-Launch Wave",
    trait: "Turns a bare landing page into an actual presence.",
    stats: { reach: 60, hooks: 64, roas: 58, chaos: 52 },
  },
  {
    id: "newsletter",
    number: "03/16",
    name: "Postman Cuso",
    rarity: "COMMON",
    rarityPct: 9,
    boost: 2,
    role: "EMAIL",
    bg: "#FFFBF2",
    art: "/assets/cuso/cards/newsletter.jpg",
    move: "48% Open Rate",
    trait: "Never lands in Promotions. Not once.",
    stats: { reach: 66, hooks: 69, roas: 64, chaos: 41 },
  },
  {
    id: "carousel",
    number: "04/16",
    name: "Slide-Deck Cuso",
    rarity: "COMMON",
    rarityPct: 8,
    boost: 2,
    role: "SOCIAL",
    bg: "#FFFBF2",
    art: "/assets/cuso/cards/carousel.jpg",
    move: "Swipe Trap",
    trait: "Slide 1 hooks them. Slide 7 closes the demo.",
    stats: { reach: 68, hooks: 74, roas: 59, chaos: 63 },
  },
  {
    id: "seo-miner",
    number: "05/16",
    name: "Keyword-Miner Cuso",
    rarity: "COMMON",
    rarityPct: 7,
    boost: 2,
    role: "SEO",
    bg: "#FFFBF2",
    art: "/assets/cuso/cards/seo-miner.jpg",
    move: "Long-Tail Strike",
    trait: "Finds high-intent keywords your rivals forgot existed.",
    stats: { reach: 72, hooks: 54, roas: 71, chaos: 38 },
  },
  {
    id: "pointing",
    number: "06/16",
    name: "Sniper-CTA Cuso",
    rarity: "UNCOMMON",
    rarityPct: 8,
    boost: 3,
    role: "CONVERSION",
    bg: "#FF51FF",
    art: "/assets/cuso/cards/pointing.jpg",
    move: "Zero-Friction Funnel",
    trait: "Cuts 4 steps out of your landing page in one click.",
    stats: { reach: 71, hooks: 78, roas: 79, chaos: 55 },
  },
  {
    id: "researching",
    number: "07/16",
    name: "Spy-Glass Cuso",
    rarity: "UNCOMMON",
    rarityPct: 7,
    boost: 3,
    role: "INTEL",
    bg: "#FF51FF",
    art: "/assets/cuso/cards/researching.jpg",
    move: "Competitor X-Ray",
    trait: "Already read all 5 of your rivals before lunch.",
    stats: { reach: 69, hooks: 76, roas: 75, chaos: 66 },
  },
  {
    id: "watching",
    number: "08/16",
    name: "Trend-Surfer Cuso",
    rarity: "UNCOMMON",
    rarityPct: 7,
    boost: 3,
    role: "TRENDS",
    bg: "#FF51FF",
    art: "/assets/cuso/cards/watching.jpg",
    move: "48-Hour Head Start",
    trait: "Catches the breakout format while everyone else sleeps.",
    stats: { reach: 82, hooks: 79, roas: 68, chaos: 74 },
  },
  {
    id: "podcast",
    number: "09/16",
    name: "Hot-Mic Cuso",
    rarity: "UNCOMMON",
    rarityPct: 6,
    boost: 3,
    role: "CONTENT",
    bg: "#FF51FF",
    art: "/assets/cuso/cards/podcast.jpg",
    move: "12 Clips from 1 Take",
    trait: "Turns one founder rant into two weeks of short-form.",
    stats: { reach: 80, hooks: 83, roas: 67, chaos: 72 },
  },
  {
    id: "idea",
    number: "10/16",
    name: "Mad-Scientist Cuso",
    rarity: "RARE",
    rarityPct: 6,
    boost: 5,
    role: "STRATEGY",
    bg: "#FFD300",
    art: "/assets/cuso/cards/idea.jpg",
    move: "30-Day Masterplan",
    trait: "Ships an entire month of campaigns before espresso.",
    stats: { reach: 84, hooks: 88, roas: 82, chaos: 85 },
  },
  {
    id: "thinking",
    number: "11/16",
    name: "Chessmaster Cuso",
    rarity: "RARE",
    rarityPct: 5,
    boost: 5,
    role: "GROWTH",
    bg: "#FFD300",
    art: "/assets/cuso/cards/thinking.jpg",
    move: "4-Week Checkmate",
    trait: "Turns one bare URL into a multi-channel rollout.",
    stats: { reach: 83, hooks: 85, roas: 89, chaos: 61 },
  },
  {
    id: "confused",
    number: "12/16",
    name: "Algo-Whisperer Cuso",
    rarity: "RARE",
    rarityPct: 5,
    boost: 5,
    role: "VIRAL",
    bg: "#FFD300",
    art: "/assets/cuso/cards/confused.jpg",
    move: "Feed Hijack",
    trait: "Decoded why that throwaway post went 10x overnight.",
    stats: { reach: 92, hooks: 90, roas: 78, chaos: 88 },
  },
  {
    id: "correct",
    number: "13/16",
    name: "ROAS-DJ Cuso",
    rarity: "EPIC",
    rarityPct: 4,
    boost: 8,
    role: "PAID ADS",
    bg: "#121017",
    art: "/assets/cuso/cards/correct.jpg",
    move: "4.8x Drop the Beat",
    trait: "Kills dead ad sets at midnight and doubles the winner.",
    stats: { reach: 91, hooks: 89, roas: 96, chaos: 84 },
  },
  {
    id: "growth-chef",
    number: "14/16",
    name: "Michelin-Chef Cuso",
    rarity: "EPIC",
    rarityPct: 4,
    boost: 8,
    role: "BRAND",
    bg: "#121017",
    art: "/assets/cuso/cards/growth-chef.jpg",
    move: "Let Him Cook",
    trait: "Zero cringe AI slop. Pure founder-grade taste.",
    stats: { reach: 90, hooks: 95, roas: 91, chaos: 86 },
  },
  {
    id: "angry",
    number: "15/16",
    name: "Deadline-Boss Cuso",
    rarity: "MYTHIC",
    rarityPct: 2,
    boost: 12,
    role: "EXECUTION",
    bg: "#FF6400",
    art: "/assets/cuso/cards/angry.jpg",
    move: "Zero Missed Days",
    trait: "Refuses to let your brand go quiet for even 24 hours.",
    stats: { reach: 96, hooks: 94, roas: 95, chaos: 99 },
  },
  {
    id: "golden-cmo",
    number: "16/16",
    name: "Golden-Crown Cuso",
    rarity: "MYTHIC",
    rarityPct: 2,
    boost: 12,
    role: "LEGENDARY",
    bg: "#FFD300",
    art: "/assets/cuso/cards/golden-cmo.jpg",
    move: "Category King",
    trait: "Replaces ten tabs and a $10k/mo agency in one screen.",
    stats: { reach: 99, hooks: 98, roas: 99, chaos: 92 },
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

/** Tries a rate-limited call gets before its 429 reaches the visitor. */
const RATE_LIMIT_TRIES = 4;

/**
 * One Sokosumi call. The site shares one API key, so a burst of visitors (an
 * invite email landing) meets the key's rate limit: a 429 is waited out, as
 * long as Sokosumi asks (at most 3 s), and tried again. A 429 changed nothing,
 * so even a write is safe to send again.
 */
async function soko(path, apiKey, opts = {}, tries = RATE_LIMIT_TRIES) {
  try {
    return await sokoOnce(path, apiKey, opts);
  } catch (err) {
    if (err.status !== 429 || tries <= 1) throw err;
    const asked = Number(err.body?.retryAfterSeconds);
    const waitMs = Math.min(3000, (Number.isFinite(asked) && asked > 0 ? asked : 1) * 1000);
    await new Promise((resolve) => setTimeout(resolve, waitMs + Math.random() * 400));
    return soko(path, apiKey, opts, tries - 1);
  }
}

async function sokoOnce(path, apiKey, opts) {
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
  const seenCursors = new Set();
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
    cursor =
      resp?.meta?.pagination?.nextCursor ||
      resp?.meta?.nextCursor ||
      resp?.pagination?.nextCursor ||
      null;
    if (!cursor || batch.length === 0 || seenCursors.has(cursor)) break;
    seenCursors.add(cursor);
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
    referredBy: Boolean(entry.referredBy),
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
    bonusSpots: entry.bonusSpots || 0,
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
