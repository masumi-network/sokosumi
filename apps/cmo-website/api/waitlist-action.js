// Serverless function (Vercel) - handles Stage 1 (one-shot Cuso capsule draw)
// and Stage 2 (Share on X boost) on the Sokosumi "CMO.xyz Waiting List" table.

const {
  TABLE_ID,
  buildPublicWaitlistState,
  clipUpstreamError,
  drawWeightedCusoCard,
  getApiKey,
  getColumnIds,
  normalizeCode,
  parseJsonBody,
  parseRow,
  queryAllRows,
  rankWaitlistEntries,
  resetColumnCache,
  soko,
} = require("./_waitlist-lib");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const data = parseJsonBody(req);
  const code = normalizeCode(data.code || "");
  const action = typeof data.action === "string" ? data.action.trim() : "";

  if (!code) {
    res.status(400).json({ error: "Missing or invalid waitlist code." });
    return;
  }
  if (action !== "draw" && action !== "share_x") {
    res.status(400).json({ error: "Unsupported waitlist action." });
    return;
  }

  const apiKey = getApiKey();
  if (!apiKey) {
    console.error("waitlist-action: SOKOSUMI_API_KEY is not set");
    res.status(503).json({ error: "Waitlist actions are paused for a moment." });
    return;
  }

  try {
    const cols = await getColumnIds(apiKey, { ensureExtended: true });
    const rawRows = await queryAllRows(apiKey);
    const parsed = rawRows.map((row) => parseRow(row, cols));

    const target = parsed.find(
      (row) => row.referralCode && row.referralCode.toLowerCase() === code.toLowerCase(),
    );
    if (!target) {
      res.status(404).json({ error: "We could not find that waitlist spot." });
      return;
    }

    if (action === "draw") {
      // Strictly one draw per founder: if already drawn, return the locked card.
      if (target.cusoCard) {
        const { totalWaitlist, rankedById } = rankWaitlistEntries(parsed);
        const ranked = rankedById.get(target.id) || target;
        res.status(200).json({
          ...buildPublicWaitlistState(ranked, totalWaitlist),
          alreadyDrawn: true,
        });
        return;
      }

      const drawn = drawWeightedCusoCard();
      if (!cols["Cuso Card"]) {
        throw new Error('Waitlist table has no "Cuso Card" column');
      }

      await soko(`/drive/tables/${TABLE_ID}/rows`, apiKey, {
        method: "POST",
        body: JSON.stringify({
          key: `draw-${target.id}-${Date.now()}`,
          patch: [
            {
              id: target.id,
              version: target.version,
              values: { [cols["Cuso Card"]]: drawn.id },
            },
          ],
        }),
      });

      target.cusoCardId = drawn.id;
      target.cusoCard = drawn;
      const { totalWaitlist, rankedById } = rankWaitlistEntries(parsed);
      const ranked = rankedById.get(target.id) || target;
      res.status(200).json({
        ...buildPublicWaitlistState(ranked, totalWaitlist),
        alreadyDrawn: false,
      });
      return;
    }

    // action === "share_x"
    if (!target.sharedOnX && cols["Shared on X"]) {
      await soko(`/drive/tables/${TABLE_ID}/rows`, apiKey, {
        method: "POST",
        body: JSON.stringify({
          key: `share-x-${target.id}-${Date.now()}`,
          patch: [
            {
              id: target.id,
              version: target.version,
              values: { [cols["Shared on X"]]: true },
            },
          ],
        }),
      });
      target.sharedOnX = true;
    }

    const { totalWaitlist, rankedById } = rankWaitlistEntries(parsed);
    const ranked = rankedById.get(target.id) || target;
    res.status(200).json(buildPublicWaitlistState(ranked, totalWaitlist));
  } catch (err) {
    resetColumnCache();
    console.error(
      "waitlist action failed:",
      err.status || err.name || "error",
      clipUpstreamError(err),
    );
    res.status(502).json({ error: "Could not update your waitlist spot. Please try again." });
  }
};
