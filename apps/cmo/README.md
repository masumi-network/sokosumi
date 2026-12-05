# CMO.xyz

CMO.xyz (`app.cmo.xyz`, `www.cmo.xyz`, and `mcp.cmo.xyz`) is an autonomous AI Chief Marketing Officer named **Cuso**. Give Cuso your website and he researches your business, builds a four-week marketing strategy, writes posts, creates visuals and short-form videos, schedules and publishes across your connected channels, monitors results, competitors, trends, and SEO, and iterates with you in chat.

## Documentation Map

- [AGENTS.md](AGENTS.md): engineering contract, architecture, and verification guide for `apps/cmo`
- [DESIGN.md](DESIGN.md): product voice, UX structure, and writing rules
- [design-system.md](design-system.md): neobrutalist visual tokens, layout rules, and component specs
- [user-flows/README.md](user-flows/README.md): end-to-end owner flows and current surface status
- [agent-flows/README.md](agent-flows/README.md): autonomous per-channel workflows and quality grading criteria

---

## What Users Can Do With CMO.xyz

### 1. Onboarding and Setup

- **Website-only hiring:** Sign up with a one-time email code (currently invite-only via `CMO_HIRE_ALLOWLIST`, with a public waitlist on `www.cmo.xyz` and headless agent onboarding at `/connect`) and enter your website URL.
- **Organizations and brand switching:** Pick an existing organization or create a new one per business, and switch between multiple Cusos from the workspace picker.
- **Live research and Brand Brain questions:** Watch Cuso read your site and answer his short yes/no clarifying questions one at a time (or skip them for later), then review your Brand Brain before approving.
- **Strategy review, subscription, and launch:** Review your strategy, choose a Starter, Growth, or Scale plan (Monthly or Yearly via Polar checkout), connect your social channels (or skip and connect inside), and launch.
- **Recovery and testing:** Retry interrupted research or strategy runs without losing saved work, start over cleanly if you want a fresh setup, or spin up an isolated Test Copy (for testers) without affecting the live brand.

### 2. Brand Brain (`/brand-brain`)

- **All 16 Brand Brain sections:** Inspect and maintain structured profiles across `company` (Company basics), `offer` (Products and services), `problems` (Customer problems), `customers` (Target customers), `buyers` (Buyers and users), `value` (Value proposition), `pricing` (Pricing and business model), `positioning` (Positioning and messaging), `competition` (Competitors and alternatives), `sales` (Sales process), `marketing` (Marketing and distribution), `content` (Content and search), `proof` (Customer evidence), `reputation` (Brand and reputation), `momentum` (Strategy and momentum), and `opportunities` (Constraints and opportunities).
- **Brand Reveal and site evidence:** Review your one-line positioning promise, three sharpest insights, buyer profiles, competitive positioning map, captured desktop and mobile site screenshots, and extracted brand colors and fonts.
- **Direct edits and AI fixes:** Edit any section directly with "Edit", or open a section and use "Tell Cuso what's off" ("Send") to ask Cuso to correct it in plain words; fixes queue cleanly and flow through into the strategy automatically.
- **Presenter profile:** Upload a presenter photo and grant consent so Cuso can produce on-brand talking-head videos when planned.

### 3. Strategy and Calendar (`/strategy`, `/calendar`, `/`)

- **Four-week marketing strategy:** Inspect the core idea, goal, buyer-weighted channels and cadences, funnel plays (Awareness, Interest, Desire, Action), recurring content pillars, example posts, and weekly focus.
- **Strategy check and Paid Ads toggle:** Answer Cuso's strategy check questions one at a time in the unified question card, click "Update strategy" whenever a "No" needs a refit, toggle Paid Ads on or off, and set a monthly ad budget.
- **Versions and mid-month steering:** Switch between or revert strategy versions, request a brand-new strategy, or edit the active month from chat (clear zero-spend edits apply directly to the strategy and upcoming unsent posts, creating a new strategy version you can roll back by approving an earlier version in `/strategy` or via the Core revert API; anything adding paid spend waits for explicit approval).
- **Today home (`/`) and live production progress:** Follow live month creation (`Plan -> Write -> Visuals -> Schedule`) right inside "This month" and calm "Being planned" / "Generating..." markers on upcoming empty days of "This week", handle urgent items under "Needs you", and review recently answered or escalated comments.
- **Calendar (`/calendar`):** Browse the full month in a color-coded weekly grid with channel and pillar filters, open any finished piece to read or edit its text, pause upcoming posts, and approve standalone drafts waiting for your OK.

### 4. Content and Social Publishing (`/calendar`, `/channels`, `/pictures`)

- **Channel connections:** Connect, switch, or disconnect LinkedIn (personal profile or Company Page), X, Instagram, Facebook (with a Page picker when your login owns several Pages), YouTube (Shorts), and TikTok.
- **Draft review and publishing controls:** Approve, decline, or rewrite drafts waiting for approval; confirm every TikTok video individually before it posts.
- **Long-form pieces and deliverables:** Read and download long-form articles, scripts, and structured chat deliverables (tables and markdown documents).
- **Pictures gallery and A/B copy iteration:** Browse every generated image under Settings -> Pictures (`/pictures`) and ask Cuso in chat for A/B opening hooks, caption rewrites, or channel-specific polish.

### 5. Paid Ads (`/channels`, `/strategy`, `/calendar`)

- **Google Ads connection:** Connect Google Ads and select the target ad account.
- **Budget and campaign review:** Set a monthly paid ad budget on your strategy and review every proposed Search Ad campaign (target keywords, headlines, descriptions, landing URL, and daily/monthly budget) directly on the Calendar.
- **Campaign lifecycle:** Launch approved campaigns, pause running campaigns, or resume paused campaigns when ready.

### 6. SEO (`/seo`)

- **Weekly SEO audit reports:** Review structured weekly reports with before/after page comparisons and measured impact tracking once changes go live.
- **Keyword research and fresh ideas:** Run on-demand keyword research and request fresh SEO page-fix or article ideas.
- **Article drafting and workflow:** Review proposed page fixes and article ideas, ask Cuso to draft a full article, mark shipped fixes live for impact tracking, or approve and dismiss suggestions.

### 7. Competitors (`/competitors`)

- **Tracked competitor roster:** Start from competitors automatically populated out of your Brand Brain, then add, edit, or remove competitors at any time.
- **Weekly competitor moves:** Review sourced weekly updates covering website changes, product launches, social activity, and Ad Library ads (when configured).
- **Turn moves into action:** Click "Add to strategy" on any competitor move to send it directly to Cuso for a counter-angle or campaign adjustment.

### 8. Trend Radar (`/trends`)

- **Watchlist management:** Start from an auto-seeded watchlist tailored to your market, add or remove accounts, and trigger a manual refresh whenever you want fresh signals.
- **Breakout detection:** Scan breakout posts and rising format clusters across social networks and Meta Ads, ranked with breakout multiples and extracted structural patterns.
- **Inspect and adapt:** Open the full pattern breakdown and transcript for any breakout and click "Use in strategy" to adapt it for your own brand.

### 9. Results and Measurement (`/results`)

- **Analytics connections:** Connect Google Analytics (GA4) and Google Search Console to feed real traffic and search metrics into Cuso's reviews.
- **Performance tracking:** Monitor published posts, social engagement, SEO clicks and impressions, and active experiments in one view.
- **Report cards and chat handoffs:** Review weekly report headlines with "Open in chat" (jumping to the full weekly and monthly update cards in `/chat`, which include "Revert these changes" when Cuso modified your plan) and launch quick-action analysis prompts straight into Chat.

### 10. Chat and Marketing Council (`/chat`)

- **Direct chat with Cuso:** Steer your marketing in plain English, expand Cuso's reasoning and tool traces under any reply, and inspect rich inline `report_update` cards, competitor-week cards, and chat-work tables or docs.
- **On-demand 12-advisor Marketing Council:** Ask Cuso to convene the Marketing Council on any strategy, launch, or tough positioning bet. Cuso loads 3 to 5 relevant advisors from a 12-advisor roster on demand and runs a structured debate featuring a designated dissenter, a Disagreement Map, a Chair Synthesis, and a clear Tripwire for when to change course.

### 11. Billing, Team, and Settings (`/settings`)

- **Subscription and credits:** Manage your Polar subscription tier and billing interval, open the Polar Billing Portal, and purchase one-time AI credit top-ups when needed.
- **Business preferences:** Configure your business timezone (used for scheduling and daily greetings) and switch between Light, Dark, and System themes.
- **Workspace collaboration:** Work with teammates in a shared room while reserving strategy approvals and billing changes for owners and admins.
- **Connect an AI agent:** Copy the `https://mcp.cmo.xyz` endpoint URL, client setup snippets (Claude Code, Cursor, Codex, OpenClaw), and a brand-aware starter prompt, or open the `/connect` setup guide.

### 12. Headless / Bring-Your-Own-Agent MCP (`mcp.cmo.xyz` and `/connect`)

- **Zero-website onboarding and operation:** Connect Claude, OpenClaw, Codex, Cursor, or any MCP-compatible host to `https://mcp.cmo.xyz` without ever opening `app.cmo.xyz`.
- **Curated MCP surface:** Access 29 MCP tools, 13 live `cuso://` resources and resource templates, 6 operational prompts, and bundled SEP-2640 skills.
- **Safe human-in-the-loop primitives:** Register Polar-first via `cuso_register`, fetch checkout links via `cuso_get_checkout_link`, poll state cleanly via `cuso_wait`, route strategy approvals and social OAuth through single-use signed callback links (`/callbacks/approve`, `/callbacks/social`), manage drafts, competitors, SEO, Trends, and chat, and list or revoke tokens with `cuso_agent_tokens_list` and `cuso_agent_tokens_revoke`.

---

## Chat With Cuso: Typical User Prompts

Day to day, founders use Chat like a working channel with a real marketing lead: steering the month's focus, announcing launches or promos, reacting to industry news, polishing hooks and captions, stress-testing big bets, and inspecting what actually drove results.

Here are 20 realistic prompts founders send to Cuso and what Cuso does in response:

### Strategy and Calendar Steering

1. **"Move all LinkedIn posts next week to Tuesday and Thursday mornings, and drop Friday's X thread."**
   Cuso applies the zero-spend calendar edit directly to the affected upcoming unsent posts (saving a new strategy version you can roll back by approving an earlier version in `/strategy` or via the Core revert API), posts a concise change summary in chat, and leaves already-published posts untouched.
2. **"We're focusing on mid-market operations teams this month instead of solo founders. Shift the next two weeks of posts to match."**
   Cuso updates the targeting angle across upcoming unsent posts in the next two weeks (saving a new strategy version you can roll back in `/strategy` or via the Core revert API) and reports exact old vs new topics and dates in chat.
3. **"Should we add TikTok to our mix next month, or double down on LinkedIn and YouTube Shorts?"**
   Cuso checks your connected channels and current performance first, lays out the trade-off without changing the live plan, and asks whether you want to connect TikTok, preview drafts for it, or focus on connected channels.

### Product Launches and Promotions

4. **"We're launching our self-serve annual plan next Wednesday at 20% off for two weeks. Build a launch sequence across our connected channels."**
   Cuso reads your current calendar and Brand Brain, asks at most one clarifying question if a key detail (like the landing URL or cutoff date) is missing, and drafts coordinated launch posts for your connected networks.
5. **"Draft a launch announcement for our new API webhook debugger that goes live tomorrow at 10:00, and hold it for my approval."**
   Cuso creates standalone draft posts tailored to each connected network using your Brand Brain voice and queues them under "Waiting for you" so nothing publishes until you approve.
6. **"Can we put $1,500 behind Google Search Ads for our spring launch next month?"**
   Because this introduces new paid ad spend, Cuso does not spend or launch anything automatically; he drafts a proposed budget and campaign plan and waits for your explicit approval.

### Content Drafting and A/B Iteration

7. **"Give me three A/B opening hooks for Thursday's LinkedIn post: one contrarian, one story-led, and one data-backed."**
   Cuso reads Thursday's actual post first, writes three distinct opening hooks grounded in your Brand Brain facts, and waits for you to pick one before overwriting the scheduled draft.
8. **"Rewrite Tuesday's Instagram carousel caption so it's tighter, less formal, and ends with a question instead of a hard pitch."**
   Cuso reads Tuesday's draft, updates only that upcoming piece to match your instructions while keeping visual alignment intact, and summarizes the before/after edit in chat.
9. **"Write a 45-second short-form video script showing how a team replaces their weekly status spreadsheet in under two minutes."**
   Cuso reads your product and video-writing skills, produces a hook-first script with visual beats and safe-area caption timing, and saves it as a draft for review.

### Repurposing Material, News, Trends, and Competitors

10. **"Here's our new changelog post: https://example.com/changelog/v4. Turn the top three features into posts for X and LinkedIn this week."**
    Cuso fetches and reads the URL first before replying, extracts verified product details from the page, and schedules or drafts tailored X and LinkedIn posts grounded in that changelog.
11. **"A major industry report just dropped saying 60% of finance teams still reconcile invoices manually. Write a timely reaction post for today."**
    Cuso researches and verifies the source details, ties the news back to your positioning without inventing claims, and creates a same-day reaction draft ready for review.
12. **"Our main rival just cut their entry price in half. Look at their latest competitor move and draft a positioning counter-angle for LinkedIn without naming them."**
    Cuso reads the recorded competitor move and your Brand Brain differentiators, avoids attacking by name, and drafts a value-and-proof LinkedIn post highlighting why buyers choose your approach.

### Marketing Council and Big Decisions

13. **"Convene the marketing council to stress-test our current strategy. Seat the advisors who disagree most, map where they agree and disagree, and recommend the sharpest changes before editing anything."**
    Cuso loads 3 to 5 relevant advisors on demand from the 12-advisor roster, runs a structured debate with a designated dissenter, delivers a Disagreement Map, Chair Synthesis, and Tripwire, and leaves the live strategy unchanged until you decide.
14. **"We're debating whether to gate our benchmark report behind an email form or publish it completely open for SEO and social shares. Run a quick council debate."**
    Cuso convenes conversion, content/SEO, and distribution advisors to weigh lead capture against organic reach for your business model, returning a clear recommendation and decision criteria.
15. **"Before we commit to next month's plan, stress-test our channel split and offer angle with a 3-lens monthly review."**
    Cuso runs the 3-lens monthly Marketing Council review across positioning, distribution, and conversion/retention against your latest performance data and flags the highest-leverage adjustments.

### Results, SEO, and Paid Ads

16. **"What worked best across our channels over the last two weeks, and what should we do more or less of next week?"**
    Cuso reads your recent post performance, GA4, and Search Console metrics, separates clear winners from underperformers, and recommends concrete next-week format and topic shifts.
17. **"Draft the comparison guide from this week's SEO report targeting 'automated inventory forecasting for small warehouses'."**
    Cuso reads the latest SEO report and Brand Brain facts, writes a structured, search-ready article grounded in real product capabilities, and saves the finished draft on the SEO tab (under Articles) and inline in Chat ("Read it" / "Download").
18. **"Show me the proposed Google Search Ad keywords and headlines for our current strategy, and remove any broad terms that could attract students."**
    Cuso inspects the current search ad entries, tightens keyword match focus and copy around commercial buyers, and keeps the updated campaign ready for your review before launch.

### Brand Brain and Voice Calibration

19. **"Update our Brand Brain: we no longer offer a 14-day free trial. Our entry offer is now a guided 20-minute live demo plus a sandbox account."**
    Cuso updates the offer and pricing sections of your Brand Brain, aligns upcoming unsent posts that still mentioned the old trial, and reports every updated section and post.
20. **"Stop using phrases like 'game-changer' or 'unlock your potential' in our posts. Keep the tone dry, technical, and grounded in concrete numbers."**
    Cuso updates your Brand Brain voice dos/don'ts and stores the preference in memory so future copywriting and quality checks enforce the sharper tone automatically.

---

## What CMO.xyz (Cuso) Does On Its Own

Once hired and subscribed, Cuso runs six autonomous pillars in the background without waiting to be prompted:

### 1. Autonomous Onboarding Research and Brand Intelligence

- Runs six-group Brand Brain research across your website and public footprint, filling all 16 structured sections with sourced findings.
- Captures desktop and mobile screenshots, logos, colors, and typography (`cmoBrandMedia`), detects existing social profiles, syncs your tracked competitor roster, auto-seeds your Trend Radar watchlist, and compiles buyer Industry Research under `Brand research/Industry`.

### 2. Strategy, Full-Month Production, and Media Craft

- Builds a buyer-weighted four-week strategy validated by save-time brand, cadence, and consistency checks.
- After subscription, executes full-month batch production (`cmo-production`) with deterministic factual and quality preflight checks, varied multi-candidate on-brand image generation, short-form and talking-head launch videos (with `alsoOn` cross-network adaptations and credit caps), and self-healing production sync if a step stalls or needs a retry.

### 3. Publishing, Comment Handling, and Performance Sync

- Automatically schedules and publishes finished posts across your connected networks on their planned dates and times.
- Reads and replies to comments on Instagram, Facebook, and YouTube in your brand voice, escalating billing questions, sales leads, or sensitive edge cases to Today -> "Needs you".
- Continuously syncs post-level engagement via `social-performance` so reviews rest on real numbers.

### 4. Scheduled Autonomous Rhythms and Memory

- **`cmo-daily-run`:** Daily operational watch covering publishing health, comments, timely opportunities, and blockers.
- **`cmo-weekly-review`:** Weekly performance review that adapts upcoming creative mix around measured winners (`weeklyMetricsAdaptation`) and posts a summary report card in `/chat` with "Revert these changes".
- **`cmo-monthly-strategy`:** Month-end review, refreshed industry research, and next-month strategy proposal.
- **`cmo-brand-refresh`:** Periodic re-check of your website and positioning to keep the Brand Brain current.
- **`cmo-strategy-nudge`:** Proactive nudges when an approved or pending strategy needs attention.
- **Nightly memory distillation:** Consolidates every owner edit, decline, and "No" answer into durable preferences for future runs.

### 5. Autonomous Market Intelligence Syncs

- **Weekly `competitors` tracking:** Monitors tracked competitors for site updates, launches, social moves, and Ad Library creatives.
- **Continuous `trend-radar` ingestion:** Tracks watchlist accounts for breakout posts, rising formats, and reusable creative patterns.
- **Weekly SEO audit and daily `seo-impact` tracking:** Re-audits your site weekly, compares before/after page changes, and runs daily `seo-impact` checks to measure organic lift after fixes go live.

### 6. Built-In Safety and Truthfulness Guardrails

- **Zero unapproved paid spend:** Cuso never launches ads or increases paid budgets without explicit owner approval.
- **Zero unauthorized cold outreach:** Cuso never sends unsolicited outreach messages on your behalf; when outreach helps, he writes structured owner outreach tasks instead.
- **Verified tool receipts and truthful status:** Every action Cuso reports is backed by persisted tool receipts, so Cuso never claims a post was published, edited, or scheduled unless Core actually confirmed it.

---

## Current Status of Partial and Upcoming Surfaces

| Surface             | Current Status                                                                                                                                                                                                                                                                         |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Newsletter**      | Live in `/newsletter` for setup, custom sending-domain verification, CSV subscriber import with explicit consent, issue editing, 1-click approve & send/schedule, and 30-day open/click stats.                                                                                         |
| **Meta Ads**        | Owners can connect Meta Ads and create paused campaign shells (objective + daily budget within the plan cap) from Calendar or Results, then finish targeting and creative in Meta Ads Manager. Google Search Ads support full launch; automated weekly ad-bid tuning is not built yet. |
| **Comment replies** | Live on Instagram, Facebook, and YouTube. LinkedIn and X comment reading and replies are not supported yet.                                                                                                                                                                            |
| **YouTube**         | Supports YouTube Shorts; long-form YouTube video upload automation is not built yet.                                                                                                                                                                                                   |
| **TikTok**          | Live with per-video owner confirmation required before each video posts.                                                                                                                                                                                                               |
| **SEO rank checks** | Weekly SEO audit reports and live-change impact tracking are live; a scheduled recurring keyword rank-check cadence is not built yet.                                                                                                                                                  |
