# Setup: later changes

**Steps (any of these, any time)**

- Adds, switches, or disconnects a social account in Channels; disconnecting asks for inline confirmation first so accidental clicks never drop a connected account.
- Connects Google Analytics, Search Console or, for a shop, Shopify under "Your numbers" in Channels (also on Results); back from Google, they are on the page they started from and the row says Connected. Search Console is the one place for Google search on Channels; once connected it links to SEO.
- Adds, edits or removes a competitor (up to 5) in "Who I watch", first on the Competitors tab, or on the Brand Brain's Competitors tile.
- Opens Settings from the account row above Cuso (Account in the top right on a phone). Channels opens first. Workspace and Personal group the settings.
- Opens Tools for Brand Brain, Strategy, Competitors, Trends, SEO, Newsletter and Pictures.
- Uses the magnifier or Command or Control plus K to search the current business. A match in a post’s text opens that post. Search also covers newsletter issues, recent chat, settings and navigation.
- Reads the CMO Terms, Privacy Policy, DPA and Imprint under Account in Settings.
- Changes the plan, checks remaining credits and the per-category breakdown (writing, pictures, short videos, talking videos, SEO audits) from the circular credits ring in the sidebar footer, in Settings, or via "See breakdown" from Chat and Results, tops up credits, opens billing.
- Changes the time zone.
- Updates talking and short video preferences under "Video and presenter" in Settings (upload or remove a consented selfie, toggle background music and hook B-roll, choose a default presenter and voice).
- Opens any unsent piece on the Calendar or Today in the centered native post preview modal to edit copy live, copy or download media, click "Regenerate visual" for a fresh image or video, edit non-social Markdown pieces (articles, newsletters, landing copy) inline, or tap the bottom-right mini Cuso launcher to send a scoped quick-chat change request with suggestion chips or custom text.
- Connects Claude, Cursor, Codex, OpenClaw, or another MCP agent from the "Connect your own agent" item in the account menu (which opens a setup modal) or under Integrations in Settings (`https://mcp.cmo.xyz`, client snippets, and a brand-tailored starter prompt).
- Hires a second Cuso for another website, and switches between them.
- Reads the AI content notice and can add cmo.xyz as a preferred Google source in Settings.
- Starts over (archives this Cuso).
- Platform admins can also run "Restart from scratch (Admin)" in Settings to clear Brand Brain, strategy, unsent posts, Cuso's chat history and pre-restart work cards, stale cached Brand research files (forcing a fresh site and video capture), and Cuso's runtime session/memory in place while keeping the subscription, credits, connected accounts, published posts, and current Cuso version, then walk straight through Brand Brain -> Strategy -> Today without paying again.
- On Strategy, taps "Ask the marketing council" (or picks the marketing council suggestion in Chat) to open Chat prefilled to stress-test the strategy across competing Marketing Council advisor viewpoints (`cmo-v30` loads only the relevant subset from 12 advisors) before changing anything.
- On Results, taps "Ask Cuso what worked" to review performance, missing measurements, and what to expand or drop next.
- Asks Cuso in chat for a change to the month.
- Asks Cuso in chat to cancel posts that have not gone out yet, for example before starting a new strategy.
- Sends Cuso a new logo or new brand pictures in chat and asks him to use them, for example after a rebrand (`cmo-v43` and later, not the live default yet; see [Asking Cuso in chat](chat-a-message.md)).
- Tells Cuso in chat to stop making posts for now, for example until the voice is right, and later tells him to go on (`cmo-v44` and later, not the live default yet).

**They expect**

- A logo or picture they gave Cuso stays when he reads the website again. Asked to stop using a brand picture, Cuso takes it out of the brand pictures; the file itself stays. Posts already made keep their pictures.
- If prices fail to load in Billing, retry to see the available plans. Open Settings, then Notifications to manage email reminders.
- Each change takes effect without breaking the month.
- Disconnecting a social account stops scheduled posts on that network until an account is connected again, updates the row to Not connected with Connect, and keeps the confirmation open with an error if the disconnect fails.
- One sign-in per Connect press; a second press while it starts does nothing, and an earlier unfinished try never blocks the next.
- Back from a finished sign-in, Channels says the account is connected and that Cuso is making its posts; the month starts at once, never behind a wait from a run before the connection. Connect on an account whose sign-in expired reconnects that account instead of refusing it as already connected.
- Money changes are confirmed before they happen.
- Start over says exactly what ends and what stays.
- Admin in-place restart is visible and allowed only for platform admins, preserves billing, credits, connected accounts, and published posts, and skips checkout after the restarted strategy is approved.
- Asked in chat to pause, Cuso pauses the month in that turn: the run making posts stops, pictures and videos still being made stop at no charge, his daily run and weekly review wait, and no new post, picture or video is started until they tell him to go on. Posts already scheduled still go out and can still be approved; Cuso says so, and asks if they want those held too. Today, Cuso's status and the month card read "Paused". Told to go on, he picks the month up within about ten minutes. Before `cmo-v44`, Cuso has no way to pause the month and must not promise one. A Cuso moved back to an older version while paused goes on making the month.
- Asked in chat to cancel unsent posts, Cuso cancels them in that turn and names what he cancelled; published posts stay live. Any member of the business may ask; approving a strategy and money stay with owners and admins. The chat is the only place to ask Cuso, so he never sends anyone to another chat.
- A clear zero-spend mid-month change asked in chat applies right away to affected upcoming unsent posts without publishing anything, comes back with Cuso's revertible update card (1-click Undo restores both the previous strategy version and moved or rewritten posts), and his chat reply summarizes what changed (what updated vs stayed untouched, and anything waiting on them) in their words, never his tools, saves or checks (`cmo-v29` and later, including `cmo-v37` live default; on earlier versions his reply adds only what the card leaves out). Any change that adds or increases paid ad spend, adds a paid ad channel, campaign, or entry, writes a brand-new monthly strategy, or comes from an exploratory/proposal-only chat waits for explicit owner approval.
