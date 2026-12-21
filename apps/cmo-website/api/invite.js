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
    const cols = await getColumnIds(apiKey, { ensureExtended: true });
    const rawRows = await queryAllRows(apiKey);
    const parsed = rawRows.map((row) => parseRow(row, cols));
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
