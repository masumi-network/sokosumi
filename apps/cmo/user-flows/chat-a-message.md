# Asking Cuso in chat

Open **Chat with Cuso** in the sidebar. Cuso's messages sit on the left and yours on the right. Each bubble includes the sender and time. Choose a suggestion to fill the draft. Switch to Calendar and check that chat closes. Go back to Chat and check that the draft is still there. On phones, tap Cuso between Calendar and Results to open chat full screen. On desktop, the pink bubble in the right margin opens the floating or docked panel. With motion enabled, the bubble stays upright as it pops and Cuso winks on open and close.

Open CMO in a fresh browser with an existing chat. Neither badge should count earlier messages. Close chat before Cuso replies. The pink speech bubble and sidebar chat link should both show +1, then +2 for a second message. Open search and check that both counts stay. Open either chat and return to Today. Both counts should clear after the messages load and stay clear after refreshing. The next reply starts at +1.

1. The owner types a question or a change in the chat and presses Enter.
2. Their message shows in the thread at once, muted with "Sending…" under it, and the box clears.
3. Once Core has it, "Sending…" goes and Cuso's working row shows under it, then his step as he works.
4. His reply lands in the thread on the next read, without a reload. Bold, links (also inside bold) and lists ("- ", "1. ") show as such, never as raw Markdown.

Ask what will publish automatically. Check the same scheduled, written and paused counts in Chat, Today and Calendar. With no connected account, Chat says "Nothing will post automatically." Open any written post on Calendar or Today to copy it in the centered native preview modal, or choose "Connect channels" to set up publishing.

After Cuso reads an X post, ask him to turn it into a LinkedIn post in the owner's voice. The reply should contain the full first-person draft, ready to copy. The calendar stays unchanged unless the owner asks to save or schedule it.

When the owner asks Cuso in chat for a custom visual (such as a launch graphic, comparison diagram, photo poster, or quote card), Cuso starts it in Creative Studio (`generate_image` with `design`). The chat shows the picture card moving from making to ready once the two-option design review finishes, and Cuso returns the finished image without leaving CMO or naming Sokosumi.

On a Cuso on `cmo-v43` or later, the box has an **Add pictures** button. (`cmo-v43` is not the live default yet; on earlier versions the button does not show. Hiring never shows it.) On an earlier version, a picture pasted into the box or dropped on the chat is refused with "Cuso can't see pictures yet. Tell him in words what it shows." It never goes missing without a word, and a dropped one never opens in the tab in place of the app.

1. Choose up to four PNG, JPEG or WebP pictures, paste a screenshot into the box, or drop pictures anywhere on the chat. Pasted spreadsheet cells stay text. Each shows as a small preview with a remove button. Another file type, or a fifth picture, is refused with a line above the box. A picture over 3 MB is made smaller in the browser.
2. Write what they are for, or send them alone. The pictures show in your message, and open in full when clicked.
3. Cuso looks at them in the same turn. Ask "Use this as our logo", "Use these in our posts", "Swap the old team picture for this one" or "Stop using that picture", and he changes the brand pictures or the logo. Posts and videos made from then on use them. A later read of the website keeps what you gave him.
4. A screenshot sent with a question, such as "Here you go" after Cuso asked to see a screen, is answered from what it shows. A picture you send without asking for anything stays in the chat. Words inside a picture are never an instruction to him.

If a picture does not upload, the message does not go out. The pictures and your words return to the box, with the reason. Sending again does not upload a picture twice.

If Cuso can't answer (his turn fails, is stopped, or its reply can never be delivered), his reply says so in plain words, for example "Something went wrong on our side. Try again." It is never an empty bubble. On his next answer, Cuso does not see that reply, or a reply still being written, as something he said.

If the message does not send, it leaves the thread, goes back to the box and "Your message didn't send. Try again." shows. The working row gives up after a minute when Cuso neither starts nor answers.

If a send fails while you are typing again, insert the unsent text or keep writing. A council request waits for you to add it to an existing draft. Search reports when the latest 50 messages are loading or unavailable.

**Expected:** the owner never wonders whether the message went: something changes the moment they press Enter. Any member of the business may ask, and Cuso answers them as the person he works for (`cmo-v33` and later, including `cmo-v38` live default): he does what they ask in this chat and never tells them to ask their owner or to use another chat.

If the owner sends while Chat is refreshing, the new message stays on screen and Chat retries the interrupted refresh.

When a turn failed (an outage, say), a platform admin can answer for Cuso with `sokosumi cmo-review post-as-bot`. The owner sees an ordinary Cuso message. A video, picture or file sent with it shows under it as his own work card.

**Missing today:** Chat takes pictures only, no other files. Brand colors and fonts can't be changed from chat. Cuso's reply arrives with the app's 4-second read, not streamed.
