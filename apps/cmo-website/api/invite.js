// Serverless function (Vercel) - resolves and claims personalized VIP
// "Skip the Waitlist" invites stored in the Sokosumi "CMO.xyz Waiting List" table.

const {
  TABLE_ID,
  clipUpstreamError,
  getApiKey,
  getColumnIds,
  getQueryParam,
  normalizeCode,
  parseJsonBody,
  parseRow,
  queryAllRows,
  resetColumnCache,
  soko,
} = require("./_waitlist-lib");

const DEFAULT_INVITER = {
  name: "Patrick Tobler",
  role: "Co-founder, CMO.XYZ",
  avatar: "/assets/patrick-tobler.webp",
};

const CMO_SIGNUP_URL = "https://app.cmo.xyz/signup";

function sanitizeAvatarUrl(raw) {
  if (!raw) return DEFAULT_INVITER.avatar;
  if (raw.startsWith("/assets/")) return raw;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "https:") return parsed.href;
  } catch {}
  return DEFAULT_INVITER.avatar;
}

/**
 * How long a warm function reuses the waitlist it read. An invite email lands
 * in many inboxes at once; without this every open read the whole table and
 * the shared API key hit its rate limit. A claim is checked again by Core at
 * sign-up, so a list a few seconds old lets nothing through twice.
 */
const ROWS_TTL_MS = 30_000;
let rowsCache = null;

/** The waitlist's rows, shared by every lookup in this instance for a short while, one read at a time. */
function waitlistRows(apiKey) {
  if (rowsCache && Date.now() - rowsCache.at < ROWS_TTL_MS) return rowsCache.rows;
  const rows = (async () => {
    const cols = await getColumnIds(apiKey, { ensureExtended: true });
    const rawRows = await queryAllRows(apiKey);
    return rawRows.map((row) => parseRow(row, cols));
  })();
  rowsCache = { at: Date.now(), rows };
  // A failed read is not kept: the next visitor reads again.
  rows.catch(() => {
    if (rowsCache?.rows === rows) rowsCache = null;
  });
  return rows;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const token = normalizeCode(
    req.method === "GET" ? getQueryParam(req, "token") : parseJsonBody(req).token || "",
  );
  if (!token) {
    res.status(400).json({ error: "Missing or invalid invitation token." });
    return;
  }

  const apiKey = getApiKey();
  if (!apiKey) {
    console.error("invite: SOKOSUMI_API_KEY is not set");
    res.status(503).json({ error: "Invitations are temporarily unavailable." });
    return;
  }

  try {
    const parsed = await waitlistRows(apiKey);
    // Everyone who ever joined, not only those still waiting: the invite skips them all.
    const totalWaitlist = parsed.filter((row) => row.status !== "archived").length;

    const invite = parsed.find(
      (row) => row.vipToken && row.vipToken.toLowerCase() === token.toLowerCase(),
    );
    if (!invite || invite.status === "archived") {
      res.status(404).json({ error: "This invitation link is no longer active." });
      return;
    }
    if (invite.claimedUserId) {
      res.status(410).json({ error: "This invitation link has already been used." });
      return;
    }

    if (req.method === "POST") {
      // Actual single-use claim happens in Core once the person finishes sign-up
      // on app.cmo.xyz (so it works with any email or OS without locking early).
      const signupUrl = new URL(CMO_SIGNUP_URL);
      signupUrl.searchParams.set("vip", invite.vipToken);
      res.status(200).json({ ok: true, redirectUrl: signupUrl.toString() });
      return;
    }

    res.status(200).json({
      ok: true,
      name: invite.name || "Friend",
      invitedBy: invite.invitedBy || DEFAULT_INVITER.name,
      inviterRole: invite.inviterRole || DEFAULT_INVITER.role,
      inviterAvatar: sanitizeAvatarUrl(invite.inviterAvatar),
      vipNote: invite.vipNote || "",
      status: invite.status,
      totalWaitlist,
    });
  } catch (err) {
    resetColumnCache();
    console.error(
      "invite lookup failed:",
      err.status || err.name || "error",
      clipUpstreamError(err),
    );
    res.status(502).json({ error: "Could not verify your invitation. Please try again." });
  }
};
