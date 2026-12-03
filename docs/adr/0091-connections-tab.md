# Connections is one list of everything you can connect

- Status: Accepted
- Date: 2026-12-01

Connect flows lived in four places: the Soko Bot's integrations, Social, SEO and Ads. Nobody could see which accounts were connected or which features read them. This record fixes one top-level list and how it is fed.

## Decisions

- **A row in Agents.** The "Work" rail group is now **Agents**: Soko Bots (with Your Soko Bot and Team under it), Marketplace (the old "Agents" row, `/agents`), Tasks, Schedules and Connections (plug icon, `/connections`). The group id stays `work` internally. The bot console (`/personal-assistant`) belongs to this group. The account menu entry keeps pointing to `/connections`. The old sign-in accounts, authorized apps and MCP sections stay on the same page under a Developer heading.
- **One Core read.** `GET /connections` returns the union: the personal Soko Bot's Composio integrations plus the popular toolkits, and the caller's own social, SEO and ad connections, with `provider`, `name`, `logoUrl`, `category`, `status`, `accountLabel`, `connectionId`, `usedBy`, `scopes`, `connectedAt`, `needsReconnect`. It lists the caller's own rows; an owner or admin also gets teammates' social, SEO and ad connections (`owner: "team"`), shown under "Shared by your team". `accountLabel` is the Google account e-mail for Gmail and Google Calendar, read once an hour per account and empty when Google does not share it. It is on the CLI and MCP (`connections list`, `connections_list`); connecting stays a person's step (ADR 0077).
- **The usage map is one typed table.** `CONNECTION_USAGE` in `packages/soko-bot/src/connection-usage.ts` lists the features that read each provider. A test fails when a provider with a reader has no entry. Adding a feature that reads a connection means adding a line.
- **Connect reuses the existing flow.** Composio rows call `startSokoBotConnect` and return to `/connections?connected=<provider>`; social, SEO and ad rows open their own page, which owns project and account choice.

- **The page uses the holder/card pattern, not the sheet style.** `/connections` is laid out like the Soko Bots section: an `AgentsSection` heading (title, one muted line, the filter and search on the right), one `HOLDER_CLASS` panel with muted group labels, and `AgentTile` cards (a card that opens a panel takes `onOpen`). Status is the shared `Badge`; Developer is a second panel. A card opens the detail sheet, as a contact does.

## Not yet

- `scopes` stays empty and `accountLabel` is empty for non-Google Composio rows: Core stores neither.
- Per-use switches: only "Show in Calendar" exists (the Calendar's own hidden-calendars cookie). Contact capture and the Soko Bot have no per-connection setting, so those uses link out.

## v4

- **Two directions, two groups.** "Connect a service to Sokosumi" holds every Composio toolkit Sokosumi offers (the whole catalog Composio lists with one-click auth, grouped by Composio's categories), plus social, SEO and ad accounts. "Connect your agent to Sokosumi" holds the hosted MCP server. Sign-in accounts and authorized apps moved to Account › "Sign-in & authorized apps"; there is no "Developer" group.
- **Accounts and Soko Bots.** `GET /connections` returns, per connection, `accounts` (label, avatar, projects) and `bots` (name, avatar). A Composio account is the owner's personal bot's. A social, SEO or ad account is usable by the owner's personal bot, the Soko Bots of the account's projects and the workspace's own Soko Bots. This is a rule of this read, not a stored grant: no table says which Soko Bot may use a project's social account.
- **What the catalog hides.** Toolkits without Composio-managed one-click auth, `composio` itself, TikTok (Zernio) and ad providers (Project ad accounts). `hiddenToolkits` in the response lists them with the reason. Nothing is widened.
- **Account row.** The account row at the bottom of the sidebar is the organization row's twin: same 32 px pill, 20 px face, padding and hover, fixed across the rail and the sidebar so its face has the organization's x.

## v6

- **One Soko Bot row, two tabs.** The Agents group rows are Soko Bot, Tasks, Schedules, Connections. "Soko Bot" opens your personal bot's settings (`/personal-assistant`, which is also where a bot is created); a Settings / Agents tab switch at the top of that page and of `/agents` leads between your bot and the team's Agents page. The row is current on both. The Marketplace row is gone: it linked to `/agents#agents-marketplace`, a section of the Agents page (bots, coworkers, marketplace), so the marketplace stays reachable on the Agents tab.
- **Calendar rail icon navigates.** The Calendar group's rail icon opens `/calendar` on the view last used (kept in `localStorage`), as well as the panel. The other rail icons only open their panel.
