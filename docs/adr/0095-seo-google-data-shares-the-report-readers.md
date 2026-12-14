# SEO Google data shares the report's readers

- Status: Accepted
- Date: 2026-12-12

Search Console and Google Analytics (GA4) data in an SEO report is read by everyone who can read that report. In an organization Workspace that is every seated member (`requireSeoWorkspace`). In a personal Workspace it is the one owner. Before this decision, some of that data was read only by the member whose Google connection produced it. A teammate saw the audit but not its index triage, site Search Console sections, GA4 landing outcomes or Search Console export samples, and could not create the indexing fix Task from it.

## Owner decisions

- 2026-11-30: Search Console data is not treated as private within an organization.
- 2026-12-09: seo-bot gets full access to all Search Console data.
- 2026-12-12: "Tasks and Google Search Console and Google Analytics data should be seen by everyone who can read the SEO report in the first place. Same boundaries." The chosen scope is "Widen for members".

## Decision

1. **The read path widens, the rows do not change.** Google rows keep `visibility: "PRIVATE"` and the `ownerId` of the member whose connection produced them. `seoGoogleDataOwnerId(actor)` in `apps/core/src/lib/seo/data-visibility.ts` gives the owner filter: any owner (`{ not: null }`) for a human in an organization Workspace, the actor's own id for a Soko Bot or a personal Workspace. Old rows become readable through the same rule. There is no migration and no row rewrite.
2. **What widens** for a human member of an organization report:
   - the audit's private rows (`PRIVATE_AUDIT_KINDS`: index triage, site evidence, index inspection, site Search Console sections) in the workspace and in the runs rows' issue counts;
   - the Google indexing fix and the site index Action of an audit, so the member can create their Task (`resolveGoogleIndexAction`, `resolveSiteIndexAction`). The staleness check looks at every member's later indexing results. A later result counts only when it holds a Google answer for the URL: an `unavailable` assessment supersedes nothing;
   - the member's own review dismissal of a Google finding or site evidence target (`requireReviewSource` accepts the teammate's evidence; the receipt stays the member's own);
   - Search Console query evidence of topic launches (`privateTopicQueries`);
   - GA4 landing outcomes and audit index inspections in the member's brief. A GA4 property id is global, so the brief keys a page's GA4 history by property, verified host and time zone, not by the reading account (`accountKey`): two members who read one property continue one history;
   - GA4 follow-up reviews of recommendations (`loadGa4PageSeries`). A page's periods continue across members who read one property and time zone; a member's own account switch retires only their older reads, and a sync's event receipts count only when the member who ran the sync wrote them. Like the other stored Google reads, the reviews stay after a member disconnects GA4: the viewer's own connection does not gate them;
   - Search Console export samples of an audit (read only).
3. **Duplicates pick the newest row.** Where several members' rows describe the same audit Task, the reads order newest first (`observedAt`, `createdAt`, `id`) and keep one row per Task and kind. GA4 landing outcomes keep the newest source per page and the newest goal comparison per page and event, so one member's comparison of another event does not hide the brief's. A Search Console read replaces an earlier one for a topic query only when it covers at least two of the topic's pages, because a read of one page cannot corroborate the query. Site Search Console rows are unique per report `sourceKey`, so they cannot repeat.
4. **A Task from report evidence may be PUBLIC and carry Search Console or GA4 evidence. Do not strip or hide it as a privacy fix.** Audit and action Tasks are created PUBLIC, and their description includes the measured evidence. This is intended.

## What stays

- **Soko Bots.** `privateMetricsAllowed`, `canReadPrivateSeoMetrics`, ADR 0057 and ADR 0061 are unchanged. A bot still reads only its own private rows, and shared chat context still skips every PRIVATE finding (`lib/seo/chat-context.ts`).
- **Consent and credentials.** Google connect, OAuth, monitor approval, Task read grants and budgets stay per member. Any new Google read, retry or upload still goes through the connection of the member who approved it: audit performance retries, page series collection, statistics collection and cache, Search Console export uploads.
- **Per-member work.** The SEO brief content, private recommendation reviews and review dismissals of findings stay with the member who wrote them.
- **Report Actions are shared, as before.** A Google indexing fix and the site index Action belong to the public audit observation, so their Action dismissal is stored without an owner, like every other report Action. Any member who reads the report can dismiss or restore it. This is intended: it is the same boundary as the Action itself.
- **Personal Workspaces** have one reader, as before.
- **Outside the report nothing changes.** Other Workspaces, public reports (`project-seo-public-report.ts` keeps stripping Search Console data), share links and PRIVATE Tasks a member cannot open stay closed.

## Consequences

- A member who did not run the audit sees its Search Console findings and can file the indexing fix Task. The Task is PUBLIC and its description lists the measured evidence.
- The PRIVATE label now means "Google data of the report, kept out of shared chat, public reports and bots", not "one member only". Code that needs the old meaning must check `ownerId` against the actor itself. UI copy says "Members of this Workspace who open this report can see ...", never "Only you can see ...".
- `readsSeoGoogleDataOf(actor, ownerId)` is the same rule for a row already in memory.
