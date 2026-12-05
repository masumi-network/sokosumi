# Trends

**Cuso does**

1. On `cmo-v30` (the live hire default) and any version with `trendRadar` enabled: seeds up to 15 watched accounts from the saved Brand Brain and tracked competitors without overwriting member edits.
2. On scheduled monthly planning and weekly review turns: reads a compact trend packet covering rising cross-account formats and repeatable breakout patterns (skipping one-off noise), keeping daily runs and ordinary chat lightweight.
3. On demand in chat (including when the owner clicks "Adapt this with Cuso" or "Use in strategy" from `/trends`): calls `read_trend_breakouts` and `read_trend_post` to inspect repeatable breakout patterns and read captions or transcripts safely behind the web-taint boundary.
4. Adapts proven hooks, pacing and visual structures into original drafts grounded in the Brand Brain's own proof, never copying competitor wording or claims.
5. On opt-in `cmo-v31` (`trendWatchlistChat: true`): lists, adds (protected as `addedBy: "cuso"`), and removes watched Trend Radar accounts when asked in chat via `manage_trend_watchlist`, with `add`/`remove` gated to untainted owner writes.

**The owner should see:** rising formats and breakout pattern cards on the Trends page (`/trends`), one-click "Adapt this with Cuso" and "Use in strategy" handoffs into Chat, original adapted drafts that match their own brand voice, and on `cmo-v31` chat-driven watchlist updates.

**Missing today:** `cmo-v31` is opt-in pending Gateway promotion (`cmo-v30` remains the live hire default); manual watchlist refresh still happens on `/trends`.
