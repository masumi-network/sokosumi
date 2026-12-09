# Navigation variants (prototype)

**Throwaway.** Branch `prototype/nav-variants`. Not for main, no PR. Question (2026-12-09): how should the app navigation work, given that the rail plus a second sub-menu column takes width, needs two clicks to reach a page, and repeats the section name.

## Open it

On mini-dev, from this branch:

```bash
pnpm install
.cursor/skills/verify-sokosumi/bin/local-stack up   # throwaway PGlite + fixtures, Web :3100, Core :8788
```

From your Mac, tunnel both ports (Web calls Core on :8788):

```bash
ssh -N -L 3100:localhost:3100 -L 8788:localhost:8788 mini-dev
```

Open http://localhost:3100/calendar?nav=a and sign in as `alice@sokosumi.test` / `Password123!`. Switch to **Alice Fixture Org** in the workspace menu (top left) to see Company with an owner's rows.

- `?nav=current` today, `?nav=a`, `?nav=b`, `?nav=c`, `?nav=d`. The choice sticks (localStorage) while you click around.
- The black pill at the bottom cycles variants (also **Alt+←/→**). × minimises it.
- The switcher and variants exist only in dev builds and Vercel previews (`NODE_ENV !== "production"`). In a production build `useNavVariant()` is always `current`.
- Stop: `.cursor/skills/verify-sokosumi/bin/local-stack down`.

## The variants

|                          | Idea                                                                                                                                                                                     | What changes                                                                                                                                                                      |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Today**                | Icon rail + sub-menu column                                                                                                                                                              | –                                                                                                                                                                                 |
| **A · One tree**         | One sidebar column. Each rail section is a collapsible heading (chevron) with its pages beneath. Chats last, because its room list is long.                                              | Rail disappears while the sidebar is open; hiding the sidebar (⌘B) brings the rail back as the collapsed state. Phone sheet is the same tree.                                     |
| **B · Rail + flyout**    | Rail only. Resting the pointer on a section opens its sub-menu as a flyout over the page; clicking the icon goes straight to the page you last used in that section.                     | The sidebar never takes page width. Chats' icon toggles the room list flyout. Escape or leaving closes it. Phone unchanged.                                                       |
| **C · Rail + page tabs** | Rail plus the section's pages as tabs at the top of the content. Icon goes to the last-used page.                                                                                        | The second column only appears where it holds content, not navigation: Chats (rooms) and Calendar (month picker, layers). Phone: tabs scroll horizontally at the top of the page. |
| **D · Rail + ⌘K jump**   | Icon-only 48px rail plus a page palette on ⌘K: pinned, recent, then every page by section; last row hands off to the existing search. Pinned pages also sit in the rail under a divider. | Second column only on Chats and Calendar, as in C. Sub-pages have no permanent UI, only ⌘K and pins.                                                                              |

Permissions are the sidebar's own rules in every variant (`visibleDestinations` mirrors `MenuItems`): Newsletter only where enabled, Fundraising and Profile only for owners and admins.

Selected vs hover vs focus: selected rows keep `bg-sidebar-accent` (A, B) or ink plus a 2px underline (C tabs); hover is a fill only (`bg-quinary`); keyboard focus is the ring. This does not include the item 358 hover fix.

## Screenshots

`screens/<viewport>/NN-<variant>-<page>-<state>.png`, all Calendar and Company, signed in as Alice in Alice Fixture Org:

- `desktop-1600/` sidebar open, 1600×1000
- `laptop-1280/` sidebar open, 1280×800
- `laptop-1280-collapsed/` after ⌘B
- `desktop-1600-b-flyout/` B with the Company flyout open
- `desktop-1600-d-palette/` D with ⌘K open
- `mobile-390/` page, 390×844; `mobile-390-sheet/` with the nav sheet open

Recreate: `VERIFY_SOKOSUMI_CHANNEL=chromium node .cursor/skills/verify-sokosumi/bin/drive.mjs nav-variants --org --viewport 1600x1000 [--state open|collapsed|flyout|palette|sheet] [--variants b,d]`.

## Comparison

Clicks: from another section to a page that is not the section's first. Width: permanent nav width at desktop (rail 72px, sidebar 224px).

|                | Clicks to a page                                                  | Nav width                                   | Phone                                            | Many sub-pages                                                                                                     | Effort to productionize                                                                                         | Risks                                                                                                                                       |
| -------------- | ----------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **Today**      | 2 (icon, then row); icon alone does not navigate except Calendar  | 296px                                       | Sheet: section row, then list: 2–3 taps          | Scrolls in the column                                                                                              | –                                                                                                               | The pain points                                                                                                                             |
| **A · Tree**   | 1 if the section is open, 2 if closed (state remembered)          | 224px (72px collapsed)                      | Good: same tree in the sheet, no section row     | Long tree: 5 sections × up to 7 pages plus the room list                                                           | Medium: rail-as-collapsed state, tree state, Instant Nav shell, tests                                           | Room list competes with nav in one scroll; the tree grows with every new page                                                               |
| **B · Flyout** | 1 to the last-used page; hover + 1 to the others                  | 72px                                        | Unchanged (no hover on touch)                    | Fine: flyout scrolls                                                                                               | Small–medium: reuses compact-sidebar overlay                                                                    | Hover intent is fragile (flicker, diagonal moves); keyboard users get no flyout; the room list is hidden by default in a chat-first product |
| **C · Tabs**   | 1 to the last-used page; 2 to others; siblings 1 (always visible) | 72px on most pages; 296px on Chats/Calendar | Good: tabs at top, 1 tap between siblings        | Company's 6 tabs take ~630px; Marketing's 7 should fit at 1280 (estimated, not captured); more scroll horizontally | Medium: tab strip in the page shell, rail-navigates, pages that already have their own tabs need one row, tests | Double tab rows on pages with in-page tabs (Files, Calendar views); the sidebar appearing on some sections only can feel inconsistent       |
| **D · ⌘K**     | 1 for pinned/last-used; ⌘K + type + Enter otherwise               | 48px; 272px on Chats/Calendar               | Weak: no ⌘K on a phone; the sheet stays as today | Scales best (search)                                                                                               | Small for the palette (existing ⌘K has go-to groups), large for discoverability work                            | New and casual users cannot find sub-pages; works only as a complement                                                                      |

## Recommendation

**C, with D's page jump folded into the existing ⌘K search.**

The rail keeps the product's map (Chats, Agents, Calendar, Records, Company, Marketing) and stops being a toggle: one click lands on a page. The sub-pages move next to the content they switch, so siblings are always one click and the section name is never repeated. The second column is kept for what is content, not navigation: the room list and the Calendar's layers. That gives the width back on most pages (296px → 72px) and gives the phone one-tap sibling tabs instead of the two-step sheet. Adding Pinned/Recent pages to the existing ⌘K (D) serves power users without another surface.

A is the safe runner-up and the industry default, but it puts the room list and every page group into one ever-growing scroll; it fixes the second click but not the width on pages that need it. B trades clicks for hover, which fails on touch and keyboard. D alone hides sub-pages from anyone who does not know they exist.

Before productionizing C, decide what pages with their own tabs (Files, Calendar's view switch, Studio) do with a second tab row.

## Code

`apps/web/src/app/(app)/components/nav-prototype/` holds the variants. Touches to shared code, all no-ops for `current`: `MenuItems` takes a `group` and exports `destinationIsActive`/`destinationTarget`; `SidebarProvider` takes `forceCompact`; the rail and context panel read `useNavVariant()`; the layout uses `NavPrototypeSidebarProvider`; the frame mounts the switcher, palette and tabs.
