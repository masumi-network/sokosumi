# Alexa-In-The-Loop human review

**Who:** every CMO owner (sees the badge on their Calendar) and platform CMO reviewers (review upcoming posts in Sokosumi Admin at `/admin/cmo-review`).

**Steps**

1. On `www.cmo.xyz` and `www.cmo.xyz/pricing`, a founder learns about Alexa-In-The-Loop: real human quality review by our CMO, included free on every plan for now.
2. Once Cuso writes upcoming social posts across live CMO workspaces, they appear in `/admin/cmo-review` ordered soonest-scheduled first, filterable by workspace or channel.
3. For each post card, Alexa chooses one of three actions (or uses keyboard shortcuts `A`/`→`, `E`, `R`/`←`):
   - **Approve:** marks the post `Alexa-Approved` and advances immediately to the next card.
   - **Rewrite:** edits the post copy inline, syncs the strategy calendar draft, and marks the post `Alexa-Approved` in one step. When she changed the words or the first comment, the owner's badge reads `Edited by our human CMO` instead of `Reviewed by our human CMO`, until the post is regenerated. Production keeps what she approved, picture included, until someone edits the post again.
   - **Regenerate:** picks Copy, Visual, or Both with an optional one-line direction note and kicks scoped CMO production to remake it. For an image post or carousel, Visual keeps the words. The platform pays for the remake: its pictures and videos never take the owner's credits. The remade post is never scheduled, approved or posted, by anyone, until she approves it; then the next production sync schedules it. A post that was already scheduled when she sent it back goes back to a draft at its time instead of going out.
4. On the owner's CMO Calendar (her face over the card's top right corner; spelled out in the open piece sheet) and on Sokosumi Web's project Social Posts view, every post Alexa approved displays the circular `Alexa-Approved` avatar badge (`Alexa-Approved · Reviewed by our human CMO`).
5. Hovering, tapping (phones) or pressing Enter on her face or badge in CMO opens a short note: "Alexa, our human CMO, checked this post's words and picture before posting." When she edited it, the note adds "She rewrote the words."
6. While a post she sent back waits to be remade and checked again, CMO shows her face with a turn arrow instead of the tick: `Alexa asked for new words`, `a new picture` (or video), or `new words and a new picture`. Its note says Cuso is making it and that she checks the post once more. Core sends these as `humanReviewRequests` on the overview and calendar. Until she approves the remake, the owner's card says "With Alexa" and "Alexa, our human CMO, is checking this post before it goes out." with no buttons, as for a held video. An owner's own remake request clears hers and is paid as usual.
7. A short video whose every cut Studio's reviewers still flagged reaches her card with "Not scheduled. The video review still found:" and their findings. The post is never scheduled and nobody can approve or post it, so the owner's card says "Alexa, our human CMO, is checking this post before it goes out." with no buttons, and Today does not count it as waiting for them. Her approval schedules it on the next production sync. A new video clears the hold; new words alone keep it. The owner pays nothing for a held video.
8. The Calendar header says once, in one quiet line, "Alexa, our human CMO, checks each post before it goes out.", adding "Her face on a post shows what she did." once she has reviewed one.

**They expect**

- Reassurance that a real human CMO double-checks post quality before it goes out.
- Fast one-keypress triage across workspaces without leaving the deck.
- Immediate visibility of which calendar posts are already `Alexa-Approved`.
- To understand who Alexa is and what she changed, on a phone as well as a computer.
- To see why a post changed when Alexa sent it back.
