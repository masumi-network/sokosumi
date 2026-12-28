// Serverless function (Vercel) - manages CMO.XYZ waitlist signups and status
// in the "CMO.xyz Waiting List" table on Sokosumi (utxo organization).
//
// Required env var (Vercel -> Project -> Settings -> Environment Variables):
//   SOKOSUMI_API_KEY   a Sokosumi API key with access to that table
// The key never reaches the browser.

const {
  REFERRAL_BOOST,
  TABLE_ID,
  buildPublicWaitlistState,
  clipUpstreamError,
  generateReferralCode,
  getApiKey,
  getColumnIds,
  getQueryParam,
  isValidEmail,
  normalizeCode,
  normalizeWebsite,
  parseJsonBody,
  parseRow,
  queryAllRows,
  rankWaitlistEntries,
  resetColumnCache,
  soko,
} = require("./_waitlist-lib");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");

  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const apiKey = getApiKey();

  if (req.method === "GET") {
    if (!apiKey) {
      res.status(503).json({ error: "Waitlist service is temporarily unavailable." });
      return;
    }

    const statsOnly = getQueryParam(req, "stats") === "1";
    const code = normalizeCode(getQueryParam(req, "code"));
    if (!statsOnly && !code) {
      res.status(400).json({ error: "Missing or invalid waitlist code." });
      return;
    }

    try {
      const cols = await getColumnIds(apiKey, { ensureExtended: false });
      const rawRows = await queryAllRows(apiKey);
      const parsed = rawRows.map((row) => parseRow(row, cols));
      const { totalWaitlist, rankedById } = rankWaitlistEntries(parsed);

      if (statsOnly) {
        res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
        res.status(200).json({
          ok: true,
          totalWaitlist,
          alreadyIn: parsed.filter(
            (row) => row.status === "vip_invited" || row.status === "registered",
          ).length,
        });
        return;
      }

      const match = parsed.find(
        (row) => row.referralCode && row.referralCode.toLowerCase() === code.toLowerCase(),
      );
      if (!match) {
        res.status(404).json({ error: "We could not find that waitlist spot." });
        return;
      }

      const ranked = rankedById.get(match.id) || { ...match, position: null, referralCount: 0 };
      res.status(200).json(buildPublicWaitlistState(ranked, totalWaitlist));
      return;
    } catch (err) {
      resetColumnCache();
      console.error("waitlist read failed:", err.status || err.name || "error", clipUpstreamError(err));
      res.status(502).json({ error: "Could not load your waitlist spot. Please try again." });
      return;
    }
  }

  // POST: join the waitlist (or return existing spot idempotently)
  const data = parseJsonBody(req);
  const email = typeof data.email === "string" ? data.email.trim() : "";
  const rawWebsite = typeof data.website === "string" ? data.website.trim() : "";
  const referredBy = normalizeCode(data.referredBy || data.ref || "");

  if (!isValidEmail(email)) {
    res.status(400).json({ error: "Please enter a valid email." });
    return;
  }

  const website = normalizeWebsite(rawWebsite);
  if (website === null) {
    res.status(400).json({ error: "Please enter a valid website, or leave it blank." });
    return;
  }

  if (!apiKey) {
    console.error("waitlist: SOKOSUMI_API_KEY is not set; signup not saved");
    res.status(503).json({ error: "Signups are paused for a moment. Please try again soon." });
    return;
  }

  try {
    const cols = await getColumnIds(apiKey, { ensureExtended: true });

    // Check if the table supports full waitlist reads so we can deduplicate & rank.
    let existingRows = [];
    let canQuery = true;
    try {
      existingRows = await queryAllRows(apiKey);
    } catch {
      canQuery = false;
    }

    if (canQuery) {
      const parsed = existingRows.map((row) => parseRow(row, cols));
      const existing = parsed.find(
        (row) => row.email && row.email.toLowerCase() === email.toLowerCase(),
      );
      if (existing) {
        let referralCode = existing.referralCode;
        if (!referralCode && cols["Referral Code"]) {
          referralCode = generateReferralCode();
          await soko(`/drive/tables/${TABLE_ID}/rows`, apiKey, {
            method: "POST",
            body: JSON.stringify({
              key: `backfill-ref-${existing.id}-${Date.now()}`,
              patch: [
                {
                  id: existing.id,
                  version: existing.version,
                  values: { [cols["Referral Code"]]: referralCode },
                },
              ],
            }),
          });
          existing.referralCode = referralCode;
        }
        const { totalWaitlist, rankedById } = rankWaitlistEntries(parsed);
        const ranked = rankedById.get(existing.id) || {
          ...existing,
          position: null,
          referralCount: 0,
        };
        res.status(200).json(buildPublicWaitlistState(ranked, totalWaitlist));
        return;
      }

      const referralCode = generateReferralCode();
      const validReferrer =
        referredBy &&
        parsed.some(
          (row) =>
            row.referralCode &&
            row.referralCode.toLowerCase() === referredBy.toLowerCase(),
        )
          ? referredBy
          : "";

      const values = { [cols.Email]: email };
      if (cols.URL && website) values[cols.URL] = website;
      if (cols.Status) values[cols.Status] = "waitlist";
      if (cols["Referral Code"]) values[cols["Referral Code"]] = referralCode;
      if (cols["Referred By"] && validReferrer) values[cols["Referred By"]] = validReferrer;
      if (cols["Bonus Spots"] && validReferrer) values[cols["Bonus Spots"]] = REFERRAL_BOOST;

      const insertedResp = await soko(`/drive/tables/${TABLE_ID}/rows`, apiKey, {
        method: "POST",
        body: JSON.stringify({
          key: `signup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          insert: [{ values }],
        }),
      });

      const insertedRow = Array.isArray(insertedResp?.data?.rows)
        ? insertedResp.data.rows[0]
        : null;
      const syntheticRow = insertedRow
        ? parseRow(insertedRow, cols)
        : {
            id: `pending-${Date.now()}`,
            version: 1,
            createdAt: new Date().toISOString(),
            email,
            website,
            name: "",
            status: "waitlist",
            referralCode,
            referredBy: validReferrer,
            cusoCardId: "",
            cusoCard: null,
            sharedOnX: false,
            bonusSpots: validReferrer ? REFERRAL_BOOST : 0,
            vipToken: "",
            invitedBy: "",
            inviterRole: "",
            inviterAvatar: "",
            vipNote: "",
          };

      const allParsed = [...parsed, syntheticRow];
      const { totalWaitlist, rankedById } = rankWaitlistEntries(allParsed);
      const ranked = rankedById.get(syntheticRow.id) || {
        ...syntheticRow,
        position: totalWaitlist,
        joinOrder: totalWaitlist,
        referralCount: 0,
      };
      res.status(200).json(buildPublicWaitlistState(ranked, totalWaitlist));
      return;
    }

    // Minimal fallback when only insert is available (preserves original contract).
    const values = { [cols.Email]: email };
    if (cols.URL && website) values[cols.URL] = website;
    await soko(`/drive/tables/${TABLE_ID}/rows`, apiKey, {
      method: "POST",
      body: JSON.stringify({
        key: `signup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        insert: [{ values }],
      }),
    });
    res.status(200).json({ ok: true });
  } catch (err) {
    resetColumnCache();
    console.error("waitlist save failed:", err.status || err.name || "error", clipUpstreamError(err));
    res.status(502).json({ error: "Could not save your signup. Please try again." });
  }
};
