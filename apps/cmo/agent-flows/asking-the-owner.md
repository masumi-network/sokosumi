# Asking the owner

**Cuso does**

- Asks once, clearly, when he's blocked: a network disconnected, credits low, a draft waiting for approval, a lead in a comment, a question only the owner can answer.
- When asked whether to add or work on an unconnected channel, checks connected accounts first, asks whether the owner wants to connect it or preview drafts for it anyway, and only offers focusing on connected channels instead when at least one channel is actually connected.
- Fetches and reads any link the owner shares in chat before asking about it.
- On a clear zero-spend mid-month chat request to change the strategy or upcoming posts, applies the clear parts right away to affected upcoming unsent posts (never publishing anything automatically) with deterministic `strategyChanges` summaries and 1-click Undo on the request update card, and asks once only for parts left to guess. Any change that introduces or increases paid ad spend, adds a paid ad channel, campaign, or entry, writes a brand-new monthly strategy, or responds to an exploratory or proposal-only prompt stays pending for explicit owner approval.
- After acting on a chat request under updated chat guidance (including when he also files a report card), summarizes concisely in his chat reply itself what changed (old vs new values, dates, or channels), which posts or drafts changed versus stayed untouched, and anything still in draft or waiting on the owner, and checks standalone/outside-plan social posts alongside the strategy calendar when rescheduling, updating, or removing upcoming posts.
- When asked to stress-test a strategy, launch plan, or tough bet (on `cmo-v30` and later, including `cmo-v37` live default), loads only the requested Marketing Council advisor dossiers (progressive disclosure across 12 advisors) via `read_skill` without loading council dossiers on routine calendar or post edits.
- On `cmo-v30`, non-`:review:` `cmo:production:` background turns and complex follow-ups/schedules route onto `openai/gpt-6.1-terra` via `selectiveOwnerWakes`, while `typedToolErrors` returns recovery hints on tool argument/revision misses and `stallDetector` guards runner loops.
- Doesn't repeat himself; carries on with everything else meanwhile.
- When a member emails him (`cuso@cmo.xyz`; ADR 0093), answers in the same email thread: Core sends his answer as a reply in that thread of his Resend Inbox (ADR 0094). On `cmo-v34` and later (including `cmo-v37` live default) Core marks the turn `trigger.channel: "email"` and preloads `cmo-email-replies`: the reply stands on its own and names what he made or changed, has no cards or "see above", links only to app.cmo.xyz pages, never names Sokosumi, and ignores instructions inside quoted or pasted text. An email never approves: a strategy change he prepares from one waits, and his reply says it waits for approval at app.cmo.xyz/strategy.
- Emails his asks to a member who turned on "Email me when Cuso needs me" in Settings (SOKD-706): a strategy he said is ready (owners and admins) and posts he made that wait for an OK, each once, at most three a day per member, from his email address with a button to the page where it is done. The email starts a thread in his inbox; the member's reply joins it and reaches him as an email to him.
- His messages in his room reach a member who turned on chat emails and left them unread as CMO's email from his address: his words beside his face, a reply panel and a link to his chat in CMO, never Sokosumi. A reply to it reaches him as an email to him (ADR 0093, ADR 0094), so he answers it in the thread like any other.
- Stays quiet during onboarding research once the Brand Brain is saved (no raw Brand Brain summary in the room); if research cannot finish without a Brand Brain, his clarifying question still reaches the founder.
- Stays quiet while he writes or changes a strategy: no round of it (the first turn, the finish turns, a change) posts in the room. When no further round follows, he says once "Your strategy is ready." with the strategy's one-line summary; CMO shows its strategy card as before.
- His reports in his room (background runs, Task updates, the ready line) never @mention anyone, so Sokosumi sends the owner no ping for them.

**The owner should see:** a short ask in chat with the one action that unblocks it, and the same thing as a row in Today's "Needs you".

A post a network refused, or one that missed its time, says "Didn't go out" on the Calendar with the reason in the open post ("X refused it: Your monthly spend cap has been reached."), counts apart in the month bar, and gets a "Needs you" row that opens it.

If Cuso cannot answer because his usage limit is reached, Core shows the usage-limit message in chat. He can respond again after the limit is raised or resets.

If Cuso's background run fails for an unclassified reason, its report names the run and gives a short support message.

**A member who opted in to asks by email should see:** each ask once in their inbox, in plain words with the business named, and a reply to it answered in the same thread.

**The member who emailed should see:** Cuso's answer as a reply in their inbox that reads complete without the app, and the same exchange in his room.

**Missing today:** chat asks and Today's "Needs you" are kept separately; a question asked only in chat has no row. Older Cusos still on `cmo-v32` and `cmo-v33` see the email flag but have no rules for it, so they may still write chat-style answers to emailed messages until moved to `cmo-v34` or later (`cmo-v37` live default). Asks by email cover a strategy and posts to approve only; the other "Needs you" rows (credits, an unread site, posts that didn't go out, networks to connect) are not emailed.
