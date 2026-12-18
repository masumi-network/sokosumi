# Reviews and learning

**Cuso does**

1. Daily (opt-in `cmo-v39`): Core checks published posts from 24 to 72 hours ago against each channel's 35-day median (at least 5 measured posts; falls back to `SocialAccountPost` when a channel has fewer than 5 CMO posts; deduplicated against the last 3 days of daily reports). When up to 2 breakout winners fire (`>=3x` median clicks, engagements, or reach above minimum floors), Cuso queues at most 1 follow-up post (respecting the 1/day reactive cap, before reading comments) and cites exact real numbers in the daily report. Quiet days add zero extra tokens.
2. Weekly: reads the week's numbers per post and channel, gives a verdict (hold, fix, test, investigate) and adjusts the coming week (`weeklyMetricsAdaptation` on `cmo-v30` shifts upcoming creative mix around measured winners while keeping channel commitments covered).
   - Check the last seven completed days. Rank by revenue, qualified leads, signups and clicks. Demand winners need a recorded click. Show sales without recorded clicks separately.
   - Keep reach and conversation separate. High reactions with zero clicks call for a clearer offer. Unknown clicks call for a tracking check.
   - Save the angle, evidence and next test in weekly learnings. Hold strategy on small samples.
3. Nightly: tidies his memory; every no, edit or decline from the owner becomes a rule for next time. The review window uses database time for recent work.
   - Opt-in `cmo-v41`: he first checks each saved rule against what happened. A rule a member corrected is replaced, not kept beside the correction. He marks a rule the day showed at work, and Core counts and dates it: `[confirmed ×N, last DATE]`, one night at most per day. Core starts a new or reworded rule as `[unconfirmed since DATE]`, in a chat turn too, and lists it for removal once it has stayed unconfirmed for 30 days. A rule the day said nothing about keeps its text and evidence.
   - A rewrite that says what his memory already says saves no new revision (every version).
   - On `cmo-v41` memory holds only what he cannot look up: no counts, statuses or lists a tool returns fresh.
4. Month end: writes the month review (with a compact 3-lens Marketing Council stress-test on `cmo-v30` covering positioning, distribution, and conversion/retention before major shifts), proposes next month (more of what worked), and makes it once the owner approves. From cmo-v21 Core researches the buyers' industry again from the 25th, so the 27th's strategy starts from this month's news, trends and competitors. After a month is made, Jev grades every piece (including cross-posted `videoOf` captions, video scripts, `hookLine`, visible carousel slide headlines and strategy-scoped `firstComment`, holding live LinkedIn to its specific skill and checking every piece against a human-and-non-slop bar at `0.55` pass probability with bounded concurrency, retry and incomplete-round resumption) against the full Brand Brain (including pending owner corrections), documented site pages and industry research before triggering one rewrite run on anything that misses.

**The owner should see:** a short weekly note; a clear month review with one decision.

**Missing today:** the month-end handoff into the next month's making isn't automatic end to end.
