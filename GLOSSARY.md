# Sokosumi

Shared product language for the Sokosumi monorepo (web, core, apple, cli, packages).

## Language

### Marketplace

**Agent**:
A Masumi-registry marketplace listing. A user hires an Agent to run a Job. Distinct from Coworker.
_Avoid_: Classic agent, bot

**Agent catalog**:
The browse tier on `/agents` under the Coworker gallery: Cardano and x402 Agents with search, category, and kind filters. Discovery only while app Hire is off — no Hire CTA and no price/credits on cards or detail.
_Avoid_: Calling Coworkers Agents in catalog copy, marketplace shop, Hire gallery

**Hire**:
Starting a Job on an Agent.
_Avoid_: Purchase, subscribe (billing), assign (Task → Coworker)

**Job**:
One run of an Agent for a user or workspace. Not a Task.
_Avoid_: Task, run (unless a UI label)

**Task**:
Work assigned to a Coworker. Not a Job.
A Task in an Organization workspace belongs to the workspace, not to the person who made it, so a refund on it has no user and shows only in the Workspace's credit history.
_Avoid_: Job, run (unless a UI label), treating a Task as an Agent hire

**Coworker**:
A vendor AI actor for Tasks and chat. Discovered on `/agents`. Not an Agent; not hired.
_Avoid_: Agent (when meaning this), Soko Bot

**Vendor grant**:
A legacy workspace-level decision about whether one vendor's Coworkers may act across that workspace on behalf of its members: pending, granted, denied, or revoked. Denied and revoked stand until a person reopens access. Distinct from Coworker workspace access (catalog visibility) and Coworker grant (per-Coworker scopes and spend policy).
_Avoid_: Permission, workspace access (when meaning this)

**Coworker grant**:
A workspace's per-Coworker permission and spending contract (`CoworkerGrant`): explicit scopes (such as `tasks.collaborate`, `credits.spend_agents`, `tasks.create_and_schedule`, `workspace.data.read`, `workspace.data.write`), a spend policy (`NONE`, `APPROVE_EACH`, `CAPPED`, `UNLIMITED`), optional credit caps, and instant pause or revoke kill switches. Third-party Coworkers never receive `credits.charge_usage`.
_Avoid_: Vendor grant (vendor-wide legacy access), Coworker workspace access (pickability)

**Task spend approval**:
A single-use, 24-hour voucher (`TaskSpendApproval`) parked when a third-party Coworker requests a credit charge that needs human approval (either under `APPROVE_EACH` or above a cap). Retrying the charge with its `approvalId` consumes the voucher atomically after verifying exact rail, agent, and price ceiling.
_Avoid_: Pre-authorization, subscription

### Soko Bot

**Soko Bot**:
A user-owned, first-party personal project manager. It helps one user operate Sokosumi, normally by delegating Tasks to Coworkers or hiring Agents to run Jobs. It is neither an Agent nor a Coworker.
_Avoid_: Hermes, orchestrator, Agent, Coworker, bot (when meaning a generic AI actor)

**Soko Bot avatar**:
The picture that stands for one Soko Bot wherever it appears. Each one belongs to at most one Soko Bot.
_Avoid_: Mascot (that is Cuso), look, crafted avatar

**Delegation**:
Creating, assigning, or managing a Task for a Coworker on the user's behalf. Distinct from hiring an Agent to start a Job.
_Avoid_: Hire (Task → Coworker), execute (the Coworker executes the Task)

**Direct response**:
A Soko Bot answer that does not create or mutate a Task or Job. Used for conversation, clarification, summaries, and advice.
_Avoid_: Self-execution (the Soko Bot manages work; it does not perform delegated work itself)

**Context packet**:
A bounded, point-in-time view of relevant Sokosumi state supplied to a Soko Bot turn, including current workspace, Projects, Tasks, Coworkers, Agents, Jobs, and pending decisions. It is a prompt input, not an authoritative copy of product data.
_Avoid_: Memory, database snapshot

**Soko Bot memory**:
Short-lived working notes maintained for one Soko Bot: active goals, decisions, preferences, follow-ups, and blockers. Product records remain authoritative.
_Avoid_: Context packet, chat history, source of truth

**Legacy Soko Bot history**:
Immutable read-only copy of chat messages created by external Hermes before
first-party Soko Bot cutover. It is shown separately from new Soko Bot turns
and never resumes an Eve session.
_Avoid_: Soko Bot memory, current turn history, Hermes chat (in product UI)

**Pending decision**:
A bounded Soko Bot proposal that needs user approval or clarification after the current turn ends. Accepting it starts a new authorized action; it never leaves a Soko Bot turn parked.
_Avoid_: Paused turn, confirmation card (presentation), Eve approval

### Developers

**Coworker developer**:
A person who builds, runs, and maintains Coworkers. Distinct from an Agent developer and from a user who assigns Tasks.
_Avoid_: Agent developer (when meaning this), calling a Coworker an Agent

**Coworker runtime**:
An external execution environment that runs a Coworker.
_Avoid_: Agent, Agent runtime

**Runtime adapter**:
A bridge between Sokosumi and one Coworker runtime. It is distinct from a Developer CLI skill.
_Avoid_: Agent plugin, Sokosumi plugin (when meaning this)

**Agent developer**:
A person who lists Agents on the Masumi registry for Hire. Distinct from a Coworker developer.
_Avoid_: Coworker developer (when meaning this)

**Developer CLI**:
The in-repo command-line client for Coworker developers and Agent developers. Complements web `/developer`; does not replace it.
_Avoid_: Treating `/developer` as deprecated, a second CLI per persona

### CMO

**CMO**:
The product at cmo.xyz: an AI agent that runs a business's marketing end to end (social media, content, ads, SEO, graphics), built on Sokosumi. People use it with their Sokosumi account and Workspaces; it holds no accounts or product data of its own. Its brand guide lives in the CMO.XYZ-Style-Guide repository.
_Avoid_: Sokosumi marketing module, second Web app, CMO account

**Cuso**:
CMO's mascot and the name of every CMO agent: a shared Soko Bot on the CMO profile that markets one Business from one Project of an organization, for every member of it. A Project has at most one, an organization may hold several, and he is found as that bot, with no CMO record beside it.
_Avoid_: CMO bot, marketing assistant, the CMO (that is the product), CMO hire (what he knows and plans belongs to the Project)

**CMO Project**:
A Project with a live Cuso. Sokosumi shows it read-only and sends every change to CMO; after Start over it is an ordinary Project again.
_Avoid_: Cuso Project, managed Project, locked Project

**Business**:
The company one Cuso markets, known by his website and named after its host. It belongs to his Project, not to the organization; one organization may market several.
_Avoid_: Organization (when meaning this), brand, client

**Cuso picker**:
CMO's list of every Cuso a person can work with, across their organizations, with the way to hire another. CMO opens on it only when a person has several Cusos and none was opened last on that device.
_Avoid_: Workspace switcher (that is Sokosumi's), Cuso switcher, Business picker

**Hiring Cuso**:
CMO's flow after identity onboarding, from the start form (website, main goal, and a new or an existing organization) until the person finishes it and CMO opens on the chat. Its last step is the checkout for a CMO plan. Every hire creates a new Project. It reuses what identity onboarding already learned instead of asking again.
_Avoid_: Onboarding, CMO onboarding (both collide with Identity onboarding)

**Tester credits**:
The 10,000 credits a person whose verified email is on Core's `CMO_SUBSCRIPTION_SKIP_ALLOWLIST` gives a Cuso in place of a CMO subscription, again once they are used up; the credits each Hiring Cuso granted before CMO subscriptions are Tester credits now ([ADR 0068](docs/adr/0068-cmo-sells-its-plans-through-polar.md)). They are Project credits of his Project with their own credit bucket type, never expire, keep him working while unspent, end his hiring without a checkout, and are written off when he stops being live ([ADR 0067](docs/adr/0067-cuso-starter-credits-are-project-credits.md)).
_Avoid_: Starter credits (the former name), trial credits (CMO has no trial), free credits (that is any admin grant), skip credits

**Test copy**:
A Cuso hired as the copy of another Cuso in the same organization, to test CMO end to end ([ADR 0073](docs/adr/0073-a-cmo-test-copy-links-its-sources-connected-accounts.md)). His Project carries the mark, his Social connections are links to the source's connected accounts, none of his posts ever publishes, and he is torn down within six hours.

**CMO plan**:
One of the three tiers CMO sells, monthly or yearly: a price and the credits it grants each month.
_Avoid_: Subscription plan (that is Sokosumi's seat-based plan), tier, package

**CMO subscription**:
One Cuso's paid CMO plan, bought through Polar. Its monthly grant is Project credits of his Project that expire at the end of the month; without an active one Cuso is paused.
_Avoid_: Subscription (alone, that is the organization's Stripe plan), CMO hire, membership

**Project top-up**:
A one-time purchase of Project credits for one subscribed Cuso's Project, bought through Polar. They expire 12 months after purchase.
_Avoid_: Top-up (alone, that is a Stripe purchase into the Organization credit pool), credit pack, refill

**Polar customer**:
The Organization as Polar knows it. Every CMO subscription and Project top-up belongs to it, whoever in the Organization pays.
_Avoid_: Customer (alone), payer

**Marketing strategy**:
A Project's marketing plan: one sentence (who, positioned as, how they find you, the offer), its funnel, channel mix and pace. Each rewrite is a new version; the Workspace's owners or admins approve one, and only that one is carried out. Its social entries are the Project's Social posts; its other pieces show on the Calendar under Marketing.
_Avoid_: Plan (in anything a person or Cuso reads; that is a CMO plan), CMO hire, strategy history (older versions are versions), content calendar (that is the Calendar)

**Brand Brain**:
What a Project knows about the business it works for (summary, voice, audience, products, competitors, channels). Every bot in the Project reads it and any member of its Workspace edits it; Cuso drafts it while Hiring Cuso. Its look (logo, colours, fonts) is the Project's logo and DESIGN.md, not part of it.
_Avoid_: Brand profile, business profile, brand guidelines (that is a Project's DESIGN.md), Project memory (what bots learned while working)

**Email thread**:
A first mail to or from Cuso and every reply that follows it, in both directions. In his shared room it is one top-level message with its replies, marked "by email". Nothing in it counts as approval ([ADR 0093](docs/adr/0093-cuso-answers-email-through-his-chat-room.md), [ADR 0094](docs/adr/0094-cuso-email-threads-live-in-resend-inboxes.md)).
_Avoid_: Email conversation, inbox, mail chat, email channel (email is how it arrives, not a room), Mailbox thread (that is a team Mailbox's)

### Tasks

**Task Manager**:
The page behind the sidebar item "Tasks": the workspace's Tasks as a board or a list, plus its Jobs.
_Avoid_: Task board, tasks page, kanban (unless a UI label)

**New Task wizard**:
The two-step flow that creates a Task: pick a Coworker or a ready-to-run task, then compose. It opens in place over the current page; it is not a page of its own.
_Avoid_: Task form, new task page

**Selectable status**:
A Task status the acting person or Coworker may move the Task to by hand right now. Core decides the set per Task and per actor; the web only shows it. Input required and Approval required are never selectable by a person: a Coworker sets them.
_Avoid_: Allowed transition, manual status option, status dropdown values

**Status picker**:
The control on a Task that changes its status: a searchable list of the selectable statuses with the current one checked.
_Avoid_: Status select, status dropdown

**Run at**:
The one time a Task is set to start, instead of now. A Task has at most one; it never repeats.
_Avoid_: Schedule, scheduled task (for a single Task), once mode

**Due date**:
The day a Task should be done by: a calendar day with no time, set on the Task page in any status except Grant pending (Web only for now; the CLI and Apple apps do not show it). Past that day, by the reader's own time zone, an unfinished Task reads **Overdue**; a Completed or Canceled one never does. It does not start, remind or move the Task, and a duplicate does not copy it. Distinct from Run at, which is when the Task starts.
_Avoid_: Deadline (in UI copy), due time

**Archived Task**:
A Task taken off the board with Archive. Its record stays; the Tasks page's Archived view lists the archived Tasks of the active workspace the reader can see, latest first, and Restore puts one back (same access as Archive). A Task that was Queued, Ready or Grant pending comes back as a Draft without its Run at, so restoring never starts work; Draft, Completed, Failed and Canceled keep their status. Notifications read at archive stay read.
_Avoid_: Deleted task, trash

**Task Schedule**:
A repeating rule plus the blueprint of the Task it makes: each Run creates a new Task from that blueprint. Not a Task; it has no Task status, only Active, Paused, or Ended. Editing it changes future Runs only.
_Avoid_: Recurring task, series task, template Task, automation

**Run** (of a Task Schedule):
One point in time at which a Task Schedule creates a Task. A single Run can be skipped, moved, or restored without changing the rule. The Run only creates the Task; the work happens when the Task is picked up, which is not part of the Run. Distinct from a Task's Run at and from a Job.
_Avoid_: Occurrence, instance

**Run now**:
A Run started by hand on an Active or Paused Task Schedule, in addition to the Runs its rule plans. It creates its Task at once and leaves the rule and the planned Runs unchanged.
_Avoid_: Trigger, manual fire, pulling the next Run forward

### Ownership of work

**Owner**:
The person who answers for a Task, Task Schedule or Job: who made it, or the person a Coworker or Soko Bot made it for. Private work is visible only to its Owner. Work a Soko Bot started on its own has no Owner, and neither has public work whose Owner deleted their account.
_Avoid_: Responsible person, requester, creator, payer, assignee, owner (when meaning the Organization owner role)

**Creator**:
The person, Coworker or Soko Bot that made a Task, Task Schedule or Job.
_Avoid_: Owner, author

**Requester**:
The person who asked a Soko Bot to act, recorded on its turns and Soko Bot schedules. A record only: it grants no access and no rights. Work a Coworker or Soko Bot makes for a person belongs to that person as its Owner.
_Avoid_: Context user, on-behalf-of user, initiator, owner

**Task participant**:
A person on a Task's participant list: added by an @-mention or by joining the Task themselves. Each one hears by the bell when the Task completes, fails, is canceled, goes overdue or has its due date moved later. Distinct from Participant, which belongs to Threads, and from Task follower.
_Avoid_: Participant (when meaning a Task), watcher

**Task follower**:
A person whose personal Soko Bot follows a Task for them. The bot tells them the same moments in its 1:1, and writes a summary when the Task completes; without a live bot they hear by the bell. Following needs a personal Soko Bot (a paused one is fine; while paused, the moments go to the bell), never adds them to the participant list, and leaving that list never stops it. UI copy says "Follow task with Soko Bot".
_Avoid_: Subscribed participant, subscriber, interested

### Calendar

**Calendar**:
A destination of its own in the sidebar (`/calendar`) that shows everything with a date. Each feature is a filter on it, chosen with Show: Tasks (Runs and Run at), Social posts, Newsletter, Follow-ups, Marketing plan and Soko Bot (the runs of your own Soko Bot's schedules and of the Project and workspace bots you share, still to come and from the last week's history, never built-in rhythms or follow-ups; any of a bot's runs in the next 90 days can be moved, skipped or restored there, as Task Schedule Runs can; the cron stays as it is). It follows the Project scope. Social embeds it locked to Social posts.
_Avoid_: Tasks calendar tab, content calendar (one calendar per feature)

**Layer**: One kind of dated thing on the Calendar, switched on or off with Show: Tasks, Soko Bot, Social posts, Newsletter, Marketing plan, Follow-ups, Days away, Meetings. Core reads each layer on its own and pages them together by time.
_Avoid_: Type (except as the `types` query parameter), feature, filter

**Connected calendar events**: The Core module that reads members' connected Google Calendar and Outlook events in a range (`apps/core/src/services/connected-calendar-events.ts`). It owns which connections a viewer may have read, how deep the provider is paged, the event model, the meeting rule (never a declined or cancelled event), the cache, the stored copy and what a failed read means. A page read never waits on the provider: a calendar with nothing saved yet is _loading_ and the open Calendar updates when it lands; one the provider refuses is _unreadable_, and its time is unknown, never free. A full read (Search) waits and still names what failed. Composio is its production adapter and an in-memory adapter serves tests. Within the sync window it answers from the stored copy while that copy is current, and reads live otherwise (ADR 0096). The Meetings layer and event Search read through it; the Soko Bot readers still call `fetchCalendarEvents`.
_Avoid_: Meetings cache

**Stored copy**: The events of one connected calendar kept in Sokosumi, three months back to twelve ahead, with only the fields its owner agreed to (ADR 0096). Deleted with the connection, when the owner leaves the workspace and when the provider revokes the grant.
_Avoid_: Import, mirror, cache

**Calendar sync**: Bringing a stored copy up to date from the provider: every 15 minutes, on first open and on Refresh. "Last synced" is when the last complete sync started reading: the copy is never newer than that.
_Avoid_: Import, refresh (Refresh is the button that asks for one)

**Folded day**: A schedule's runs on one day shown as one entry with a count ("12 runs"). Core always counts the whole day; a folded day is never split across pages.
_Avoid_: Collapsed run, pill (that is how Web draws it)

### Social publishing

**Social account**:
An external publishing identity on a social provider, such as an X account. It may be connected to more than one Project.
_Avoid_: Integration, Project account

**Project social connection**:
A Project's authorization to publish through one Social account. A Project may have multiple connections, including to different accounts on the same provider.
_Avoid_: Social account (when meaning the Project authorization), integration account

**Social**:
The workspace page (`/social`) where a Project's Social posts are planned, scoped to one Project by `?projectId=`. It is not one area of a Project's own page: like the Calendar it is a destination of its own that reads the Project scope, and it embeds the Calendar locked to Social posts.
_Avoid_: Social module page, Project social tab, Social media page

**Social accounts**:
The section of Social where Social connection managers view and manage the scoped Project's Social connections. It is not a Project settings surface and not a Calendar surface.
_Avoid_: Social account (when meaning the external publishing identity), integrations page

**Social connection manager**:
An interactive human user who belongs to a Project's Workspace and may view, connect, reconnect, or disconnect that Project's Social connections. Coworkers, orchestrators, and API keys are not Social connection managers.
_Avoid_: Connector (the person who completed OAuth), automation

**Reconnect social connection**:
Reauthorizing a Project social connection with the same Social account after it needs authentication again. It cannot change the external publishing identity.
_Avoid_: Replace, connect another account

**Replace social connection**:
Disconnecting a Project's current Social account and connecting a different one. It is a deliberate identity change, not reconnecting.
_Avoid_: Reconnect, edit connection

**Social connection audit record**:
A non-executable record of a Project social connection lifecycle event, including the Project, Social account identity, action, actor or scheduler, timestamp, and provider outcome. It never contains OAuth values.
_Avoid_: Active connection, credential log

**Social scheduling authorization**:
The consent granted when a Social account is connected that lets the Project's scheduler publish through that Project social connection until it is disconnected.
_Avoid_: Per-post approval, connector approval

**Social post**:
One piece of content a Project intends to publish through exactly one Project social connection at one planned time. Not a Job or a Task.
_Avoid_: Job, Task

**Social statistics**:
Available metrics for a connected social account and its published content, with freshness, metric periods, units, and accessible-history coverage. Account totals retain the provider's metric period; a publication-date filter selects posts and does not define when engagement occurred.
_Avoid_: Engagement over the selected period, treating an unavailable counter as zero

**Social account post**:
A read-only cached publication retrieved from a connected account's provider history, including posts created outside Sokosumi. Distinct from a schedulable Social post; identified by the connected account and provider post ID.
_Avoid_: Draft, scheduled Social post, importing history as publishable content

**Social comment**:
A comment someone left on one of a Project's published Social posts. Mentions, direct messages, and comments on Social account posts published outside Sokosumi are not Social comments.
_Avoid_: Social interaction, engagement, reply (when meaning the comment)

### Ads

**Ad connection**:
A Project's Composio authorization to one ads provider (Google Ads or Meta Ads), granted by an interactive human user who belongs to the Project's Workspace. It may expose several Ad accounts.
_Avoid_: Integration, Social connection

**Ad account**:
A provider ad account (Google customer, Meta `act_…`) that a Project chose to manage through an Ad connection.
_Avoid_: Social account, advertiser

**Ad campaign**:
A provider ad campaign inside an Ad account. Sokosumi manages Ad campaigns only, not ad sets or ads. New Ad campaigns are always created paused.
_Avoid_: Ad, Task, Job

**Market profile**:
A Project's keywords, country, and language that scope its market lookups.
_Avoid_: Audience, targeting

**Market ads**:
Other advertisers' recent ads found for a Market profile, shown with preview images. Not the Project's own Campaigns.
_Avoid_: Competitor ads, ad library

### Task payments

**Task payment claim**:
The Cardano escrow payment record for a Task.
_Avoid_: Purchase (Job hire), x402 payment

**Task x402 payment**:
The x402 signed-authorization charge for a Task. The parent is the Task; do not drop that from the name while this is a Task-scoped record.
_Avoid_: X402Payment (unmarked), x402 payment (when meaning the payment node's attempt), treating this as a Job hire payment

### Notifications

**Notification**:
An in-app alert about something that happened for the user or their workspace (for example a job update, vendor grant, billing, or system event).
_Avoid_: Message (when meaning an alert), toast (toasts are a delivery mechanism, not the domain object)

**Notification Center**:
One chronological list of the user's notifications, shown in the header panel and on the full notifications page. Reading is the only change a reader makes to a Notification; a reader never removes one.
_Avoid_: Inbox, activity feed (unless intentionally renaming the product surface), clear or delete (when meaning a reader removing notifications)

**Needs you**:
The Notification Center view that lists only Notifications whose request is still open on the record they point at: a task or job paused on input, a pending vendor grant or coworker access request. Answering the request is what removes a row; reading it does not. One row per waiting record, the newest.
_Avoid_: Actionable inbox, to-do (this is a lens over Notifications, not a task list), unread (a read row still needs the reader until answered)

**Mentions** (Notification Center view):
The Notification Center view that lists only Notifications for a User mention of the reader, and their reminders, read or not. A direct message is not a mention and stays out; an @mention written inside a Direct is one. Its tab counts the mentions still unread, so reading one lowers the count and leaves the row.
_Avoid_: Inbox, mentions badge (that is the room's sidebar count), counting direct messages as mentions

**Account notice**:
A workspace- or account-level call to action that is not itself a notification, but may surface next to notifications in the Notification Center.
_Avoid_: Notification (for this cue), banner (unless referring to a specific layout)

**OS banner**:
The operating-system alert shown for a Notification on a device, whether Sokosumi is open or closed.
_Avoid_: Push notification (when meaning the banner itself), toast (toasts are in-app only), browser notification

**Push opt-in**:
A user's explicit consent to receive OS banners while Sokosumi is closed; one switch per user, with device registrations underneath.
_Avoid_: Notification opt-in (that phrase gates email today), subscription (when meaning consent)

### Header identity

**App chrome**:
The persistent sidebar and header on authenticated pages: nav, membership-visible rooms, Workspace switcher, and Notification Center. On desktop the sidebar's header holds the Workspace switcher at its start and Search and New task at its end, as Linear's does, and the header ends in Notification Center; the Sokosumi wordmark is not part of it (Home is a nav row instead), and stays on sign-in, marketing and the loading screen. On desktop the sidebar is either shown in full or hidden completely, never a strip of icons; the sidebar toggle at the start of the header shows and hides it, and while it is hidden the toggle carries a dot whenever a chat has something unread ([ADR-0058](docs/adr/0058-the-sidebar-hides-instead-of-collapsing-to-a-rail.md)). The phone keeps its own top bar: the Workspace switcher at the start on the five tabs, else Back with the name of the page above, and at the end Search, New task (Tasks has its own round button instead), the project filter on the pages it changes (and on Menu while a picked project scopes its links), and Notification Center; its sidebar sheet keeps the wordmark in its header.
_Avoid_: Topbar, shell (unless meaning the loading frame), rail or collapsed sidebar (there is no icon rail)

**Workspace switcher**:
The control at the start of the sidebar's header, before Search and New task, that shows the active personal or organization workspace (avatar, name shortened with "…", the switch arrows the project title also carries), as wide as its content and no wider than the room the buttons leave, and lets the user switch between them, as Linear's does. It hides with the sidebar; nothing stands in for it in the header. On the phone it starts the top bar on the five tabs. This is the identity/context control, not the Notification Center entry point or the account chip, which keeps the account actions. It only lists workspaces the user actually has, and opens even when there is one, because Create workspace lives in it. If they have no personal workspace, it offers an explicit create action — it does not create one by switching.
_Avoid_: Profile menu (unless a separate account menu is introduced), notification avatar, header switcher

### Feature badges

**Announced feature**:
An item of the sidebar that a Badge campaign can point at, named as the sidebar names it: a page such as Files or Content Studio, or an action such as Search or New task. The set is fixed by the product; admins choose from it, they never invent one. Opening a page anywhere under it opens the feature; an action is opened by using it.
_Avoid_: Feature (alone; collides with beta and feature flags), badge target, route

**Badge campaign**:
One time-boxed announcement of an Announced feature, with a start and an end set by a platform admin. At most one per Announced feature at a time. A later campaign for the same feature announces it again, even to users who opened it before.
_Avoid_: Announcement, release, feature flag

**New badge**:
The "New" mark on an Announced feature while a Badge campaign runs: a pill on its nav row, or a dot on the sidebar header's New task button. Shown only to users whose account existed before the campaign started, and gone for good in that campaign once the user opens the feature.
_Avoid_: NEW tag, beta badge, unread badge

### Account access

**Security check**:
The human check on public account-email entry points (sign-up, sign-in, password reset, email code, verification resend, email change), not on OAuth sign-in. Usually invisible; it asks for interaction only when the visitor looks automated.
_Avoid_: Captcha, Turnstile (in product copy), bot check

**Log in**:
Starting a Sokosumi session on Sokosumi's own pages, with an email code, a password, a passkey, or a provider. "Login" is only ever a noun.
_Avoid_: Login (as a verb), Sign in (except in Sign in with Sokosumi)

**Email code**:
The six-digit code Sokosumi emails to log in or to prove an address at sign-up. It lasts 10 minutes and allows five wrong tries. Copy calls it just "code".
_Avoid_: Login code, OTP, magic link

**X sign-in link**:
The connection between an X identity and a Sokosumi user that lets the person log in with X. Sokosumi creates the link automatically when X confirms a matching verified Sokosumi address, or the person connects X in Account Settings. Later logins use the X subject. The link carries the X handle and grants no publishing access.
_Avoid_: Project social connection, X publishing connection

**Pending X sign-up**:
A sign-up started with X that is waiting for the person to prove an email address. A Sokosumi account is created when they confirm the code.
_Avoid_: Unverified account, provisional user

**Sign in with Claude**:
Logging in to CMO.xyz from its Claude connector with a Claude account, when the person picks "Continue with Claude". Only CMO.xyz's MCP server offers it. A new account waits as a pending sign-up until the person accepts CMO's terms; an address Claude does not confirm is also proven with the email code. Later logins use the Claude subject, the only thing stored.
_Avoid_: Claude login, Anthropic sign-in, Claude SSO

**Sign in with Sokosumi**:
Signing in to a product outside sokosumi.com, such as CMO, with a Sokosumi account on Sokosumi's own sign-in page. Sokosumi is the only place accounts are created; the other product never sees the password and does not share Sokosumi's session.
_Avoid_: Shared login, SSO (when meaning a shared session), CMO sign-up

**First-party client**:
A product run by Sokosumi itself, such as CMO or the Sokosumi Apple app, that uses Sign in with Sokosumi. A person is never asked to authorize it.
_Avoid_: Trusted client

**Sign-up attribution**:
Where a person came from before creating their Sokosumi account: the campaign, referrer and page that brought them. Recorded once per account and read only by people, never to change product behavior.
_Avoid_: Sign-up metadata, UTM data (except for the utm_* values themselves), referral source

**Sign-up origin**:
The product a person created their Sokosumi account through: Sokosumi itself or a first-party client such as CMO. Every account has exactly one, and Sokosumi decides it, never the link the person followed.
_Avoid_: Source (that is the UTM source), referrer, entry product

**Sign-up context**:
The named values the sign-up origin handed over when the account was created, each a text, number or yes/no, such as CMO's `url` of `nmkr.io`. Kept on the account unchanged; only the person and admins read it.
_Avoid_: Sign-up metadata, sign-up intent, sign-up data, sign-up parameters

**Impersonation**:
A platform admin acting as a non-admin user in a full one-hour session, started from the admin user overview with a required reason. Badged by a persistent "Acting as {name} ({email})" banner with an Exit control on every app page; every start is audit-logged with actor, target, and reason, and every stop with actor and target (stopping takes no reason by design).
_Avoid_: Login as, switch user, mask

### Workspaces

**Personal workspace**:
A user-owned workspace (no Organization). At most one per user. Optional — created only when the user chooses personal as their first workspace, or later adds one. Not created on signup and not required for invitees who join an organization. It can be deleted only when the user still has at least one organization workspace.
_Avoid_: Default workspace, account workspace, personal organization

**Organization workspace**:
The workspace owned by an Organization. Created with that Organization. Members act in it through organization membership, not by owning the workspace row.
_Avoid_: Team workspace (unless the product renames it), company account

**First workspace**:
The first workspace a user can act in after signup: either a personal workspace they create, an organization they create, or an organization they join via invitation. Until it exists, they cannot use the product. After it exists, they cannot return to zero workspaces.
_Avoid_: Default workspace, home workspace, onboarding workspace

**Identity onboarding**:
The hard-gated post-signup flow for a user who does not already have a first workspace. First screen: confirm display name (prefilled when known) and choose Personal vs Organization. Personal creates a personal workspace. Organization runs the create-organization wizard; the product becomes usable once that organization exists (wizard step 0). Creating an organization does not require a verified email. Users who join via invitation or join link skip it. Sokosumi and CMO each run it in their own app; in CMO, Organization asks for the organization's name and website.
_Avoid_: Onboarding (retired intro slides + plan checkout), account setup, onboardingCompleted (removed — first workspace is the state)

**Workspace gate**:
The dedicated authenticated route used when the user cannot use the product yet. It is where they resolve pending organization invitations and join links, or complete identity onboarding. No app chrome. Leaving is sign out or finish. CMO has its own gate, which sends a person with pending invitations to Sokosumi to resolve them.
_Avoid_: Onboarding page, welcome, accept-invitation as a separate post-signup product (the gate owns that moment)

### Projects

**Project scope**:
The one project the reader is working in, or `All projects` (the workspace, including work without a project). Opening a project selects it: there is no way to view one project while scoped to another or to none.
_Avoid_: Active project, current project filter, opening a project as something separate from selecting it

**Project switcher**:
The header control that shows and changes the Project scope: one searchable list with no group headings, Pinned projects first, then Recently visited projects, then the rest in activity order, and Create project at the end. An X beside it returns to `All projects`. Closed projects and the reader's Hidden projects never appear in it.
_Avoid_: Flyout, project picker, project selector, Manage projects as a way into the list

**Project Overview**:
The selected project's own page (Overview, Design, Memory, Bots). Reached from the Work group's first item, which reads **Projects** and opens the Projects list while the scope is `All projects`, and reads **Overview** with the project's avatar while a project is selected. The nav never shows both. Its Overview tab opens with the project's Running, Waiting and Done task counts, the In progress, Input required and Done columns of the project's Tasks board, each a link to that board, and shows the Workspace column's two panels under the project's Properties, scoped to the project.
_Avoid_: Project detail page, project settings, Manage project

**Projects list**:
Every project in the workspace as a grid of cards, one view at a time: Open (the default), Hidden, or Closed. A project that is both Closed and Hidden shows under Closed. Pinned projects come first, then the rest in activity order, the same order as the Project switcher.
_Avoid_: Manage projects, project management page, All projects (that is the scope, not this page)

**Workspace column**:
The two panels beside the Projects list's Open view: Needs you (the Notification Center view's rows, newest first) and Recent activity. Only what the reader can act on or just changed; the recap of what happened while they were away stays on Home. Not shown in the Closed view. Project Overview shows the same two panels scoped to its project: Needs you lists only requests about the project's tasks and jobs, and Recent activity only the project's events, including when the project is Closed or Hidden, so its history stays readable.
_Avoid_: Dashboard, team overview, sidebar (that is the app's nav), usage panel

**Recent activity**:
The newest task, job and project events across the workspace's open projects, minus the reader's Hidden projects, whoever caused them: the same events that set a project's last activity. Distinct from Notifications, which are only what was sent to the reader.
_Avoid_: Activity feed (when meaning the Notification Center), history (the full searchable record), notifications

**Closed project**:
A project whose close has finished: its scheduled work is stopped, its history kept, and it cannot be reopened. Out of the Project switcher's list, and in the Projects list only under its Closed view; the Open view is the default. Opening one still makes it the Project scope, so its history stays readable, and the switcher then marks it Closed. A project that is closing, or whose close failed, is not yet Closed. Closed is the archive: there is no separate archived state.
_Avoid_: Archived project, deleted project, inactive project

**Tracked competitor**:
A competitor a Project watches, up to five. Members add, change and remove them on the Project's Competitors page; in a CMO Project, Cuso's Brand Brain research fills the list and CMO changes it ([ADR-0072](docs/adr/0072-competitor-monitoring-is-a-project-feature.md)).
_Avoid_: SEO competitor (a site that ranks for the Project's keywords), rival, watched company

**Competitor check**:
The weekly reading of a Project's Tracked competitors: each one's website and pricing page, news, ads and Instagram numbers. Off until a member turns it on; 3 credits per competitor a week. A CMO Project's runs while its Cuso is paid for.
_Avoid_: Competitor scan, competitor audit, monitoring run

**Competitor signal**:
One thing a Competitor check found, with its source's title, publisher, address, date and own words. Written once and never edited; "This week" may only say what its signals say.
_Avoid_: Finding, alert, competitor update

**Pinned project**:
The current user's personal pin of a project they can read. Not shared, and not capped. Product UI: Pin / Unpin; the API and database say star ([ADR-0036](docs/adr/0036-project-pins.md)). Activity never moves a Pinned project, and there is no reorder mode: the order is `starredAt` ascending, which here really is the time of pinning. Pinned from the Projects list row or the project header, never from the Project switcher, which is a shortcut rather than a place to curate. Closing a project keeps the pin but drops it out of the switcher for good. Distinct from a Pinned room and a Pinned message.
_Avoid_: Starred project (API-only name), favorite, treating this as a Pinned room

**Hidden project**:
A project the current user has set aside as not theirs: personal like a pin, never shared, and the opposite of one, so hiding a Pinned project unpins it. It leaves the Project switcher's list, the Projects list's Open view and Recent activity, and appears only in the Hidden view, where Show project brings it back. Hiding never hides a request: Needs you still lists one from a Hidden project.
_Avoid_: Archived project, muted project, unfollowed project, leaving a project (membership does not change)

**Recently visited project**:
A project this reader opened, newest first, tracked per device rather than on the server. Follows the Pinned projects in the Project switcher's list, ahead of the rest in activity order. Distinct from the activity order the projects list uses: `lastActivityAt` is derived from task, job and project events, so opening a project does not move it and the two orders disagree on purpose.
_Avoid_: Recent project (says nothing about whose), active project, last activity

### Networks

**Network**:
Mainnet or Preprod: the side of Sokosumi a person is working on. Their account, Organizations, Workspaces, subscriptions and plans are the same across Sokosumi (fiat billing is Mainnet-only); every Agent, Job, credit and on-chain or x402 payment belongs to exactly one Network.
_Avoid_: Environment (that is production, preview or local), deployment, testnet, test mode

**Preprod credits**:
Admin-granted credits for testing on Preprod. Spent only on Preprod and never counted with Mainnet credits; not bought through Stripe or Polar.
_Avoid_: Test credits, sandbox credits, Tester credits (a CMO term)

**Network scope**:
The Network and shared data available to work on one Network.
_Avoid_: Network unit of work, Network context, current Network

### Billing

**Seat**:
A purchased place on a **paid** Organization (Stripe self-serve or enterprise) that can be assigned to one Member. Assignment is a license to use the product (Tasks, projects, files, jobs, spend). It is not a private credit grant. Purchased count is the cap on assigned Seats. Added Seats apply and bill right away. Removed Seats stay until the next renewal, with no refund; at that renewal the newest seated members lose the Seat and the oldest stay. On **free**, every member is seated; there is nothing to assign. Unseated members can use **chat**. Other product areas stay in the sidebar but explain that an assigned Seat is required. Owner and admin also keep settings, billing, and Seat assignment. A Task created while seated stays org work: schedule fire continues; the unseated creator cannot open it. Coworkers must check whether they can bill (usage / Task writes fail closed without a Seat).
_Avoid_: License, slot (unless a UI label), workstation, treating a Seat as a personal credit balance, treating Task assignee as a human, unpaid seat flags, unlimited-on-free as an admin control

**Organization credit pool**:
Credits owned by an Organization. Free period grant is the free monthly amount (250), shared by every member. Paid self-serve period grant is purchased seats × credits per seat, spent by assigned Seats. Enterprise keeps its own shared pool. OTC/admin grants sit in the same pool. Distinct from personal credits.
_Avoid_: Org balance (ambiguous with Stripe), member credits, seat credits (that reads as a private per-member grant), scaling the free 250 by member count

**Project credits**:
Organization credits only a charge for one Project may spend, drawn before the Organization credit pool. Seats still gate them. Left out of the organization's balance. They come from a CMO subscription's monthly grant, a Project top-up, or Tester credits.
_Avoid_: Project balance (it also includes the pool), project budget, project wallet

**Personal credits**:
Credits owned by a User with no Organization. Spent only in a personal workspace.
_Avoid_: Account credits, default credits, treating these as spendable in an organization workspace

### Mailboxes

**Mailbox**:
A shared email address of an Organization workspace on `cmo.xyz`, such as `acme-sales@cmo.xyz`, whose mail its roster, or every verified member when it is shared, reads in the app. Distinct from Cuso's address, and from a person's own Gmail or Outlook that a Soko Bot connects to.
_Avoid_: Inbox (that is the Resend object behind it), shared inbox, team email, email channel

**Mailbox thread**:
A first email to a Mailbox and every email after it in the same conversation, both directions, shown as one item in the Mailbox. Never a chat message.
_Avoid_: Email thread (that is Cuso's), Thread (that is a chat reply chain), conversation, ticket

**Mailbox roster**:
The people named to read a Mailbox, each with the access **Read** or **Read and reply**. Being a Workspace member, owner or admin does not put someone on it. A Mailbox shared with everyone in the Organization is read and replied to without it.
_Avoid_: Mailbox members (when meaning the Workspace's members), subscribers, assignees

### Chat rooms

**Channel**:
A named, organization-owned chat room people join by membership, not by participant set. Distinct from a Direct.
_Avoid_: Room (all chats are rooms), conversation

**Channel slug**:
The unique handle for a Channel in its organization (`#team-soko`). The create UI collects the handle first; the display name is derived from it (`team-soko` → `Team Soko`) and can be edited before submit. After create the slug is stable: renaming the Channel does not change it. Name and slug need not match. Directs have none.
_Avoid_: Room slug (Directs have no slug), treating the slug as the Channel’s identity (that is `id`), vanity URL, requiring the slug to match the name, regenerating the slug on rename

**Channel topic**:
An optional short description of what a Channel is for. Distinct from the Channel name and Channel slug. Absent when unset or blank. Directs have none.
_Avoid_: Description, purpose, bio, treating a Direct as having a topic

**Sidebar row**:
Any one-line item in the app sidebar: Soko Bots, a nav destination, a section heading (a nav group's, Chats, or a chat section's), Catch up, a room row, an archived row. 28px with a pointer, 44px on the phone sheet. Its leading mark sits in one 24px slot centred 28px from the sidebar's left edge, and its label starts on one column at 48px; the denser row moved neither, because a 24px slot still fits a 28px row. An icon in the slot is 14px with a pointer and 16px on the phone sheet, so a 14px glyph leaves 5px of the slot on each side and the label 13px clear of it. A section heading is the one row with no leading mark: its title starts at the slot's left edge, and its chevron follows the title, hidden at rest and kept, pointing right, while the section is closed. The slot's left edge is what is fixed, not its width: a group Direct's stack of up to three faces grows it to the right, so that row's first face still sits on the axis and only its name starts later than the column. A Channel row's mark is its kind glyph; every face in the sidebar is 20px, the Soko Bot row's included, because a filled circle that fills the 24px slot edge to edge outweighs the 14px hairline glyph beside it. A stack pays 2px of leading padding a lone face does not, so its first face lands on the same line. Height, slot and icon size belong to the row primitive (`SidebarMenuButton`, `SidebarRowSlot`), not to each list, so a new kind of row cannot drift from the rule. Not a Sidebar row: the 64px header with its Workspace switcher, Search and New task buttons (controls in the header, not nav rows), the project title under the Soko Bot row (the project scope's name, semibold, shortened with "…", with switch arrows, not a chevron, so it does not read as a section's fold; it opens the project menu; it titles Work, Records and Marketing, which hang from a hairline down their leading side 16px in, under its first letter, so their rows keep the slot and the label column but sit 17px further in than the Chats block, which is outside it; its name starts at 16px like a section heading's title, with no mark and no slot), the account chip (footer chrome pinned to the bottom edge, 48px, its face still on the 28px axis), and six items that may take more than one line because a 28px row cannot hold what they say — the Soko Bot row while it shows a bot's name and status line (or, where Direct messages lists your Direct with that bot, that Direct in its place: the bot's status line under the name and the team's Soko Bots as a link at its end, so the bot is listed once), a guest room's host organisation line, an Elsewhere row's workspace line, a pending External invitation's card with Accept and Decline, a section's empty text, and a room's inset unread Thread rows ([ADR-0037](docs/adr/0037-thread-unread-leaves-room-unread.md)). The first five still use the slot and the label column. A row that takes more than one line keeps its own height, never less than a row's, and its hover covers every line. The inset Thread rows sit under their room's row rather than in it, present only while a Thread is unread and never more than three and an overflow row.
_Avoid_: A taller featured row, a card in the row list, a per-list leading box, a mark that grows outward from its centre, a Channel avatar or a colour per Channel (Channels have no image, and five hues repeat across a dozen Channels so the repeats read as meaning)

**Chats** (sidebar):
The sidebar's chat area as one block under a heading that reads like Work, Records and Marketing: Catch up first, then any Elsewhere rows, then Pinned, Channels, External, Archived and Direct Messages. The heading folds the whole block, in memory only like the nav groups, and while folded it is marked when a room inside holds something for the reader, as a folded chat section is. It carries the Unreads filter's chip at its end, and while the filter is on, Mark all as read just before the chip. Outside the project scope's hairline, so its heading starts at 16px. The phone's Chats page is this list titled by the page itself, so it draws no second heading.
_Avoid_: A rule between the nav and the chat area, Catch up floating between them

**Catch up**:
The first row of the Chats block: one entry for everything the reader missed, opening the written overview and the unread Threads. A plain Sidebar row whose one count is what waits on the reader (the needs-you pill), else the unread Threads mark, and none at zero; its accessible name states the count in words. While the Unreads filter is on, the count is hidden and Mark all as read stands beside the chip, on the Chats heading (on the phone's Chats page, which has no heading, at this row's end in the count's place). Its page also lists the unread rooms of the reader's other workspaces.
_Avoid_: Inbox, a second count, the Unreads chip on this row in the sidebar

**Elsewhere row**:
A Sidebar row under Catch up for a room of another of the reader's workspaces that holds something unread, naming the room and its workspace; opening it starts a Room visit. At most five show, mentions first, except that every room naming the reader always gets one; the rest share one row that opens Catch up. Muted rooms, Pinned rooms and rooms shown in every workspace get none. Pin on its menu moves the room to Pinned.
_Avoid_: External row (External channels are something else), other-workspace row

**Room visit**:
Working in a room of another of the reader's workspaces while the active workspace stays as it is. The room works in full, and its header names the workspace it belongs to; choosing that name switches there.
_Avoid_: Peek, chat-only workspace, switching to read

**Unreads filter**:
The chat list's switch between All and Unreads: on, it keeps only rooms with Room unread or an unread Thread, with Pinned always shown. Its switch is the Unreads chip (⌘⇧U): at the end of the Chats heading in the sidebar, at the end of the Catch up row on the phone's Chats page, which has no Chats heading. The reader's choice is remembered per browser — one value for every organisation, shared by the sidebar and the phone's Chats page — and never flips by itself: with nothing unread it stays on and the list reads All caught up.
_Avoid_: Inbox, unread view, resetting to All when caught up, a per-organisation or per-account setting

**External channel**:
A Channel that host-organization members can browse and join, and that people outside that organization can join only as a Guest — without becoming organization members and without a seat.
_Avoid_: Public channel (host-org only), guest channel, shared channel

**Guest**:
A platform user on one External channel’s room roster who is not a Member of the host Organization. Scope is that channel, not the organization. They keep their own workspace; they do not switch into the host organization.
_Avoid_: External user, outsider, limited collaborator, org guest (there is no org-level guest role)

**Direct**:
A chat room whose identity is its participant set, not a Channel name. Self Direct, human 1:1, multi-human group, coworker 1:1, or personal assistant 1:1. Has no Channel slug. A group Direct may carry a Group name; the name labels it but never identifies it. A Direct with only humans is a Personal Direct and shows in every workspace; a Direct with any coworker or Soko Bot belongs to one workspace and shows only there.
_Avoid_: Conversation (retired), treating a DM as a Channel

**Group name**:
An optional shared label on a group Direct, seen by every member in place of the member list. Any member may set, change, or clear it while the Direct is not archived, and each change is recorded in the room with who made it. Clearing it restores the member list. A Direct is a group Direct because it was started for three or more humans, so one that later shrinks keeps its Group name. Naming does not turn the Direct into a Channel: it stays under Direct Messages, private, slug-free, and keeps its members; starting a Direct with the same people opens the named one ([ADR-0040](docs/adr/0040-group-name-is-separate-from-stored-room-name.md)).
_Avoid_: Channel name, nickname (a Group name is shared, not per-reader), room title

**Self Direct**:
One private Personal Direct per user for notes and to-dos, with that user as its sole human member and no AI members. Identified by a canonical self key, not by remaining member count. Shared across available workspaces without requiring a personal Workspace. Created on demand, survives Organization exit, and is removed by account deletion. Shown as “{name} (you)”; sending notes triggers no self-notifications or AI work.
_Avoid_: Notes channel, per-workspace self-chat, treating a former group with one remaining member as Self Direct

**Send to yourself**:
A room message action that posts a quote of that message into the sender's own Self Direct. The quote remembers its source room, so opening it follows the Message link. The copied author and snippet stay after the user loses access to the source room; only the link stops working. Not offered inside the Self Direct itself.
_Avoid_: Forward, share, bookmark, saved message

**Quote**:
A durable copy of one room message (author, snippet, first attachment) carried on another room message. It stays after the source is edited, deleted, or no longer readable. A quote from another room remembers its source room, and opening it follows the Message link. A user may quote across rooms only when they can read the source room and every user member of the target room is a member of it too, so the snippet never reaches someone who cannot follow the link. Pasting a Message link into the composer turns it into the pending quote; removing that quote puts the plain link back. A quote can be the whole message, with an empty body, except in a Coworker 1:1, which needs words to answer. Coworkers and Soko Bots quote within one room only.
_Avoid_: Reply (that is a thread), forward, Unfurl of an internal link, quoting into a room with readers outside the source room

**Coworker 1:1**:
A Direct with exactly one human member and exactly one coworker. It belongs to the workspace it was started in, which pays for the coworker's work, and shows only in that workspace; a Soko Bot 1:1 is scoped the same way.
_Avoid_: Channel @mention thread, mixing extra humans or coworkers into this shape, treating it as a Personal Direct

**Personal Direct**:
A Direct whose members are all human: Self Direct, human 1:1 or group. Owned by no Organization or workspace, so it shows in every workspace and survives Organization exit ([ADR-0059](docs/adr/0059-human-directs-belong-to-no-workspace.md)). A user may start one, 1:1 or group, with anyone they share an Organization or an External channel with, whichever workspace is active; a group may mix people from different Organizations. Once started it stays writable even when its members no longer share anything. There is one per participant set.
_Avoid_: Org Direct (retired: every human Direct is personal), team DM, workspace DM, account DM, global DM

**External** (sidebar):
The chat sidebar section for External channels. Distinct from Channels and Direct Messages. Shown when that set is non-empty. Every External channel the reader is on appears in every workspace, whether their Organization hosts it or they are a Guest; browsing the host Organization's External channels to join one happens only in its workspace. Directs list under Direct Messages, including Personal Directs with a Guest.
_Avoid_: External channel (that is the room), guest sidebar

### Chat membership

**Membership-visible rooms**:
The set of chat rooms the current user is a member of and may see in the chat room list (sidebar / chats list) for the current workspace. The list shows that whole set. Losing membership removes a room from this set.
_Avoid_: Roster (for this set), channel list (unless referring to a specific UI label)

**Room roster**:
The set of human and coworker members of one open room. Distinct from membership-visible rooms.
_Avoid_: Sidebar rooms, room list (when meaning who is in the room)

**Self on Channel roster**:
A Member who creates a Channel or saves its host-org roster stays on that room roster. They cannot omit themselves in the member picker. They leave with Leave, or another member removes them. The last remaining member cannot leave.
_Avoid_: Permanent creator, unchecking yourself as Leave

**Membership revoke**:
The event that the current user is no longer a member of a room — by remote removal (kick / roster remove), voluntary room leave, or because they left or were removed from the host Organization for a room owned by that Organization. After revoke they must not remain in membership-visible rooms for that room.
_Avoid_: Access revoke (when meaning coworker workspace pilot access, not room membership)

**Organization exit (chat)**:
When a user leaves or is removed from an Organization, they lose every chat room membership on rooms owned by that Organization (Channels, including External ones it hosts, and the Coworker 1:1s and Soko Bot 1:1s of its workspace). They do not keep host-org rooms as guests. Personal Directs and rooms of other organizations are unchanged. Rejoining the organization does not restore Channel memberships. Channels left with no human members are soft-archived. Rooms left with no human members also lose their pending guest invitations and live invite links.
_Avoid_: Soft demote to guest on org leave (retired for org exit), cascade-strip other guests when last host exits org (not part of this rule)

**Former member** (Direct):
A human a Direct was started for who is no longer in it. Read from the Direct's participant key, which outlives the membership. The Direct is still shown as being with them (name and dimmed face), never as the reader alone. A deleted account leaves no profile to show.
_Avoid_: Ex-member, removed user (when meaning the Direct's view of them), treating the remaining reader as the Direct's other party

**Read-only Direct**:
A Direct whose every other participant (human, coworker or Soko Bot) is gone, with at least one Former member. Its history stays readable and searchable; Core refuses new messages, uploads and Reactions (editing or deleting one's own messages still works), and clients show a notice in place of the composer and offer no Reactions, Quotes or new Threads (a Thread that already has replies still opens). Pinned messages are Channel-only, so a Direct never had them. A group Direct with anyone else still in it stays writable.
_Avoid_: Archived direct (archiving is a different, reversible action), locked chat

### Chat pins

**Pinned room**:
The current user's personal sidebar pin of a membership-visible room, which shows in every workspace ([ADR-0062](docs/adr/0062-a-pin-follows-the-reader-across-workspaces.md)). Not shared. Product UI: Pin / Unpin; a Pinned room of any kind lists under the sidebar's Pinned section only, in the reader's one order across workspaces, and activity never moves it. A room of another workspace carries a Workspace tile, and opening it starts a Room visit. The reader changes that order in the section's reorder mode (a handle per row: drag, or arrow keys), which moves the same list in every workspace; outside it a pinned row is an ordinary row. That order is the membership's `starredAt` ascending, which a reorder rewrites (`PUT /chats/rooms/starred`), so `starredAt` is a sort key, not the time of pinning. Distinct from a Pinned message.
_Avoid_: Starred room (API-only name), favorite, followed room, treating this as a Pinned message

**Workspace tile**:
The workspace's small face at the end of a Pinned row, for a room of another workspace only: its logo or favicon, else the initial of its name, or the reader's avatar for the personal workspace. Muted at rest, it stands in the column the room menu uses, and its full name is in the row's tooltip and accessible name. Not on an Elsewhere row, whose second line names the workspace.
_Avoid_: Workspace badge, workspace indicator

**Pinned message**:
A top-level Channel message on that Channel's shared pin list. Everyone on the room roster sees the same list. Distinct from a Pinned room.
_Avoid_: Announcement (a use of this), pinned room, thread pin

**Saved message**:
A room message one reader saved for later, on their private Saved list (Catch up's Saved tab). Any message they can read, in a Channel, Direct or Thread. Nobody else sees it. The list reads each message live, so a deleted message or a room they left drops out. Distinct from a Pinned message, which is shared, and from Send to yourself, which copies the message.
_Avoid_: Bookmark, starred message

**Decisions list**:
Catch up's Decisions tab: every message Jev read as a decision made (chat signals, readers' corrections applied) in the rooms the reader's sidebar lists, newest first. Read or unread, muted rooms and Thread replies included, because muting silences alerts, not access. A deleted message or a room they left drops out. Distinct from a room's decision log (one room, in its header) and from the Catch up overview, which covers unread decisions only. A detected decision, not a formal approval.
_Avoid_: Decision register, approvals

### Chat reactions

**Reaction**:
One user's emoji on one room message. The user, the message and the emoji identify it; there is no separate reaction id. A user either has a given Reaction or does not.
_Avoid_: Toggle (the old API verb), like, vote

**Pending reaction**:
The sender-local add or remove of a Reaction shown before the server confirms it. It overlays that emoji only; it is dropped on confirm, rolled back to the last confirmed state on failure, and never seen by other participants. Distinct from a Pending message.
_Avoid_: Optimistic reaction (jargon), local reaction

### Chat presence

**Presence**:
Whether a human participant is currently reachable in the **active organization** — they have at least one live client connection on that workspace. App-shell (any Sokosumi surface with a live connection, not chat-page-only), not room-scoped. Other organizations see Offline. Multi-device: any connected device in that organization makes the person reachable (aggregate by user, not by single connection id).
_Avoid_: Session freshness, last seen (that is a separate timestamp), membership, Ably channel subscribe alone without a presence signal, equating one connection id with one human, treating presence as reachable in every org at once

**Online**:
Presence state: reachable and recently active in a connected client.
_Avoid_: Logged in, has session, has unread

**AFK**:
Presence state: reachable (still connected) but idle — no recent activity on any connected client that counts for activity.
_Avoid_: Offline, invisible, away (unless product renames the label)

**Offline**:
Presence state: not reachable — no live client connection (after any disconnect grace the system applies).
_Avoid_: AFK, logged out (logout implies offline but offline does not require logout)

**Last seen**:
A coarse timestamp of recent session activity (e.g. org members table). Not the same concept as Presence; must not drive green-dot Online/AFK/Offline.
_Avoid_: Presence, online status

### Chat message body

**Room message body**:
The markdown string stored for a chat room message (what was sent). Presentation may turn some plain text into links without changing the stored string.
_Avoid_: Wire content (implementation jargon), rendered HTML (that is display, not the body)

**Bare domain**:
In a room message body, a plain hostname with optional path, query, or fragment and no URL scheme (e.g. `google.com`, `naturstein-koester.de/path?q=1`). Shown as a clickable link in the room after send; not converted while typing in the composer; not rewritten in storage.
_Avoid_: Autolink (ambiguous with GFM scheme/`www` links), live link (composer does not convert bare domains while typing)

**Channel link**:
In a room message body, a `#` immediately followed by a membership-visible Channel’s current name or slug (no space after `#`). Presentation shows it as a clickable link to that Channel after send; the stored markdown is unchanged. Distinct from User mention: no stored mention row, no paging. The composer `#` picker inserts a chip that looks like a User mention but serializes to this plain text; it is not a stored mention row.
_Avoid_: Channel mention (that reads as User mention), hashtag, linking a Direct, treating `# Heading` (space after `#`) as a Channel link, Message link

**Message link**:
A URL that opens a room and jumps to one specific room message, for a reader who can already read that room. Distinct from a Channel link, which is `#name` or `#slug` in a room message body. Not a public share.
_Avoid_: permalink, public share, Channel link, vanity slug URL

**Unfurl**:
A page-preview card scraped from a URL in a room message body and stored on that message. The same cards for every viewer. Distinct from the URL in the body.
_Avoid_: Metadata preview, embed when meaning this card, treating the body link as the unfurl

**Removed unfurl**:
An unfurl the message's human author took off the message. Gone for everyone. The body URL stays. It stays gone while that URL remains in the body. Not a body edit. Not a personal hide.
_Avoid_: Hidden unfurl, dismissed Quote, edited message, composer opt-out

**Unfurl snapshot**:
Sokosumi's own stored copy of an unfurl's preview image, taken when the unfurl is scraped. The card shows the snapshot, never the source image.
_Avoid_: Cached image, proxied image, hotlinked image, og:image (when meaning the copy)

**Message image gallery**:
The distinct image attachments of one room message, in body order across all its attachment rows, stepped through one at a time in the image viewer. Never other file kinds, a quote's or unfurl's image, or another message's images.
_Avoid_: Lightbox, carousel, room gallery (the gallery is one message, never the room), slideshow

### Chat outbound delivery

**Outbound delivery status**:
The sender-local lifecycle of a message they just sent in a room channel or thread: **pending** (not yet accepted by the server), **confirmed** (server accepted; durable for others), or **failed** (could not be delivered). Other participants only ever see confirmed messages. Distinct from Mention status (coworker @mention lifecycle on a user message).
_Avoid_: Optimistic message (jargon), sending status (when meaning only the composer spinner), delivery receipt / read receipt (those are about other people, not this lifecycle)

**Pending message**:
A room message row shown only to the sender while outbound delivery status is pending. It is not yet a durable server message.
_Avoid_: Temporary message, local-only draft (draft lives in the composer, not the transcript)

**Failed send**:
A room message row whose outbound delivery status is failed. The sender may retry or remove it; it is still not visible to other participants until a retry becomes confirmed.
_Avoid_: Error toast (toasts may accompany failure but are not the domain object), undelivered draft

**Client turn id**:
Opaque identifier the sender client assigns to one outbound send and its retries so the server creates at most one durable room message for that turn in a room. Distinct from the server message id assigned only after the send is confirmed.
_Avoid_: Message id (server id after confirm), request id (transport-level)

**Send queue** (classic channel / thread):
Per-composer single-flight ordering of outbound classic POSTs: at most one in-flight send per channel composer and per thread composer; further sends wait their turn. A failed send does not block the queue. Distinct from coworker stream send.
_Avoid_: Global room lock (channel and thread do not share one queue)

### Chat threads

**Thread**:
A reply chain under one top-level room message (the parent). A parent becomes a thread only after it has at least one non-deleted reply. Not a room and not a membership-visible room.
_Avoid_: Channel, conversation, inbox, treating a thread as a room

**Thread list**:
The per-room list of that room’s threads, shown in the thread side panel. Every thread in the room, sorted with unread threads first, then by last reply. The overflow target for the sidebar's capped inset rows. Still per-room: not a cross-room inbox.
_Avoid_: Unread threads (as the name of this list), treating this as a cross-room surface

**Transcript**:
The ordered messages of a Room or a Thread as the reader sees them: confirmed history plus Pending messages and Failed sends. A room's main transcript excludes Thread replies; a Thread's transcript holds only its replies, below the parent.
_Avoid_: Timeline (the loaded history alone), feed, history (when Pending messages are meant too)

**Open room**:
The one room whose Transcript a client shows, with what lives and dies with it: the open Thread, Pins, the Thread overview and where a jump lands. Opening another room starts it clean.
_Avoid_: Selected room (the sidebar's pick, which can differ while the Threads view covers it), current conversation

**Look**:
The user’s high-water mark in a Thread: they opened it, and that moment is stored. Distinct from Room last-read and from being a Participant. Look clears; it does not opt a lurker into unread. Opening the Thread, posting a reply, or Mark all threads Looks it. Advancing Room last-read does not Look.
_Avoid_: Replied, Participant, lastLookedAt, Room read receipt (that is a different mark on a different table). Do not use “looked” in product UI (say unread / mark as read)

**Room last-read**:
The user’s high-water mark on a room’s main transcript. Distinct from Look. It advances only once the newest message has been on the reader's screen, so leaving a long unread run halfway keeps the room unread. Advancing it clears Room unread and that room’s mention badge; Thread unread is untouched, because clearing that is Look's job ([ADR-0037](docs/adr/0037-thread-unread-leaves-room-unread.md)).
_Avoid_: Look, lastReadAt (storage), treating this as reading Threads

**Room read receipt**:
Which members of the Room roster have advanced their Room last-read past a given moment. Shown as **Seen by**: in the newest message's bottom-right corner, the three most recent readers plus a `+N` — grey and unringed until hovered, and opening a list of who read it, when, and who has not. The room header carries the same faces larger, but that stack is the whole roster, the viewer and the machines included, merely _ordered_ by read recency so the four that fit are the freshest readers; its `+N` counts the room, not the readers. Derived from Room last-read alone — nothing new is stored and nothing is asked of the reader. Humans only: Coworkers and Soko Bots are never counted. Driven by the roster, so a member who left stops counting. A Guest viewer on an External channel sees no read times at all; host members still see the Guest’s. Marked unread stays private and does not rewind it. Says nothing about Threads — that is Look.
_Avoid_: Look, delivery receipt, last seen, Room unread, treating a face as “read your reply”
Rides the existing room channel under its own event name, published by Core and marked ephemeral: the client only subscribes, so unlike Typing ([ADR-0033](docs/adr/0033-typing-rides-its-own-ephemeral-channel.md)) it needs no second channel and no capability change.

**User mention**:
A human @-reference to a user on a room message (main transcript or Thread). Distinct from Mention status (coworker turn lifecycle).
_Avoid_: Mention status, ping (unless UI copy), treating a coworker thinking-state as this

**Participant**:
A user of a Thread who authored the parent, has a remaining reply in that Thread, or is the target of a remaining user mention on the parent or a remaining reply. Distinct from Look. A user mention makes them a Participant immediately. Neither room mute nor a Muted thread blocks it. Live on remaining messages: delete the last own reply or the only mention and it drops, unless another path still holds.
_Avoid_: Follower, subscriber, treating Look (opened it) as participation

**Room unread**:
The count of unseen non-self top-level messages in this room after Room last-read. Replies in Threads do not count — they are Thread unread, and they surface on the Thread ([ADR-0037](docs/adr/0037-thread-unread-leaves-room-unread.md)). A User mention inside a Thread is the one exception: it marks the room as well. Replies from before the user joined the room do not count. Drives sidebar **bold**, and a numeric affordance shown unless the reader switches it off (`hideRoomUnreadCount`, shown by default, [ADR-0038](docs/adr/0038-room-unread-count-is-on-by-default.md); [ADR-0027](docs/adr/0027-room-unread-count-is-a-reader-opt-in.md) for why it is separate from the mention badge). Not the mention badge.
_Avoid_: Attention, attentionReplyCount, counting thread replies, counting lurker thread replies, using the mention badge as the message unread count

**Unread divider**:
The line in a room's main transcript above the first message counted by Room unread, and where the room opens when there is one, unless the reader followed a link, notification, search result or pin to a message. Any room's main transcript can show one, Directs and External channels included; the Thread panel never does. Placed from Room last-read as it stood when the reader opened the room, and fixed for that visit: messages that arrive meanwhile, and the reader's own posts, do not move or remove it; the next visit places it again. A visit ends when the reader opens another room, reloads, or relaunches the app; switching tabs or backgrounding does not end it. Thread replies never place it, and neither does a User mention inside a Thread, though that marks the room unread. Marked unread alone places none, because it names no message. A Muted room still has one.
_Avoid_: New messages line, read marker (Seen by's word on Apple), unread badge, moving it as messages arrive

**Unread thread**:
A Thread the user is a Participant of, with at least one non-self reply they have not cleared. Never-looked still counts if they are a Participant. A Muted thread does not count, unless a remaining reply mentions them. Sorts the thread list, tints the parent message's reply bar, and renders as an inset row under its channel in the sidebar (capped at 3, then an overflow row into the thread list). It is the room's second number, beside Room unread and never folded into it.
_Avoid_: Unread (when meaning the room), never-replied, treating Look-without-Participant as unread, attention threads, folding this into Room unread

**Muted thread**:
A Thread one reader silenced. It stops counting toward Thread unread and stops writing CHAT notifications for them, while they stay a Participant ([ADR-0030](docs/adr/0030-thread-mute-overrides-participant.md)). A user mention on a reply still breaks through. Unmute also Looks the Thread, so the silenced stretch does not arrive at once. Per reader and per Thread; not the room mute.
_Avoid_: Unfollow, unsubscribe, leave thread, room mute, treating it as dropping out of Participant

**Mark all threads**:
A per-room action that Looks every unread Thread the user Participates in. Does not mark the main transcript read. Does not Look lurker Threads.
_Avoid_: Mark room as read, Mark all notifications

### Chat coworker thought

**Mention status**:
The lifecycle of a coworker @mention on a user message (calling → thinking → replied or failed). It is not the coworker’s reply body and not Thought.
_Avoid_: Reply status, thinking badge (as the name of the concept)

**Thought**:
The coworker’s reasoning text for a turn (provider reasoning / summary parts), distinct from the answer body. Shown live as the current beat while the turn is open, and after the answer as a Thought disclosure.
_Avoid_: Chain-of-thought (unless product means hidden provider CoT never sent to the client), internal monologue

**Thought disclosure**:
The collapsed control on a coworker assistant message that reveals Thought (and duration when known) after the answer is available or when reloading a message that already stored Thought.
_Avoid_: Reasoning accordion, steps panel (Hermes-specific layout names)

### Chat typing

**Typing**:
A human room member is composing a message to a room's main transcript right now. Live and ephemeral: never stored, never replayed, and it lapses on its own when the person stops, so a closed tab or a dropped connection clears itself without anyone sending a stop. Every room, Channels and Directs alike. Humans only — a coworker's turn is announced by Thought. Per person, not per device: the same person typing on two devices is typing once.
_Avoid_: Presence (reachability in the organization, not activity in one room), Draft (a saved composer string that outlives the session and is restored on open — restoring one is not Typing), Thought (a coworker's reasoning), Online, treating an attachment or an emoji picker as Typing (the signal is about text, so that it never lies)

**Typing line**:
How a room says who is Typing: one name, two names, or the fact that there are more than two. Named in the order people started, so a new typist joins the end rather than resorting the line; somebody who went quiet long enough to disappear and then types again is starting afresh, and joins the end. Sits below the composer where there is already room beneath it, and above the composer where there is not — narrow layouts, where it holds its space, because the composer must not move under someone mid-sentence. Either way it costs the transcript nothing it was not already spending. The open room only — Typing never reaches the sidebar, where bold, the mention badge and the unread count already compete for a row.
_Avoid_: "N users are typing" (rooms hold people, and a count is not what the reader wants), an animated indicator (it reads as a coworker thinking), a Typing dot on a sidebar row, spelling out three or more names (they truncate, and a truncated name is worse than none)

### Mac app releases

**Stable release**:
A numbered version of the Mac app, such as 1.0.0, that every direct-download install is offered as an update. The only kind of build that updates itself.
_Avoid_: Production build, GA, latest (the newest build of any kind)

**Beta build**:
The newest build of the Mac app from main, signed and notarized for direct download but never offered as an update. Testers install it by hand and leave it when a newer Stable release reaches them.
_Avoid_: Prerelease (the GitHub mechanism, not the product term), nightly, Alpha build (the TestFlight track was removed on 2026-10-09)

### SEO

**Audit**:
VERIFIED: A named, Workspace-owned collection of related pages, checks, evidence, statistics and action Tasks. It can be created without a Sokosumi Project. An optional native Project link supplies work context. Evidence: `packages/database/prisma/seo.prisma` (`SeoAudit`) and `apps/core/src/services/seo-audit.service.ts` (`createSeoAudit`).
_Avoid_: SEO project, personal assistant, bot profile

**Page selection**:
VERIFIED: A saved subset of an Audit's pages for repeated checks and monitoring. Each execution freezes the selected page IDs and version. Evidence: `ProjectSeoScope` and `ProjectSeoAnalysis` in `packages/database/prisma/seo.prisma`.
_Avoid_: Project, Audit (when referring only to a saved subset)

**Check**:
VERIFIED: One SEO analysis execution over selected pages. Full and light audits are check kinds; their output is a Report. Evidence: `seoAnalysisKindSchema` in `apps/core/src/schemas/project-seo.schema.ts`.
_Avoid_: Audit (when referring to the persistent collection)

**Report**:
VERIFIED: Captured evidence from a completed check, imported with its source and observation time. Evidence: `apps/core/src/services/project-seo-import.service.ts`.
_Avoid_: Project, Audit (when referring to the evidence file alone)
