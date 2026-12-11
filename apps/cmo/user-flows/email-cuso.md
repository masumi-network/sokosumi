# Emailing Cuso

1. A member of the business emails `cuso@sandbox.cmo.xyz` (later `cuso@cmo.xyz`) from the address of their verified account.
2. Core checks who wrote (aligned DKIM, verified account, a member of a business with a Cuso) and posts the email in Cuso's shared chat as that member's own message: the subject and what they wrote, without the quoted history, and their attached files as links.
3. A member who works with Cuso for several businesses first gets "Which business is this about?" by email, with their businesses numbered, oldest first. They reply with the number or the exact name; Core then posts their first email to that business's Cuso. An email that names no business is kept for later, posted after the first once they choose, and the question goes again, at most three times a thread. Core never guesses and asks again in every new thread.
4. Cuso answers it in the chat like any message from them. Their next email in the same thread lands under the first one, and Cuso's answers with it.
5. Cuso's answer goes back as an email in the same thread, from `Cuso <cuso@sandbox.cmo.xyz>` (`CUSO_EMAIL_FROM`): his words, an "Open in CMO.XYZ" link to his chat and the CMO.XYZ by Sumico, Inc. footer. Replying to it continues the thread. A reply that failed, stopped or hit the usage limit sends the words the chat shows; an answer that stayed silent sends nothing, and a thread gets at most ten replies an hour.
6. In the chat, the member's email shows "by email" beside the time, and the rest of its thread is folded under it ("2 replies"), closed until opened.

**When Core answers without Cuso** (one short email with a link to app.cmo.xyz, at most once per address and kind a day, never naming Sokosumi):

- An address with no account, or one whose email is not confirmed: sign in to CMO.XYZ with this address, then write again. Only when the mail passed DKIM; otherwise silence.
- A member whose mail fails aligned DKIM: "I couldn't verify that this email came from you", write in the app.
- A verified person with no Cuso: hire Cuso in CMO.XYZ, or, if they may not hire yet, that CMO.XYZ is invite-only.

**Expected:** the member gets Cuso's answer by email in the same thread and can keep replying. Everyone in the business sees the conversation in the chat, marked "by email". An emailed change that needs approval is prepared and waits on the Strategy page; an email never approves anything. A paused or out-of-credits Cuso answers with the words the chat shows.

**Missing today:** a paused or out-of-credits Cuso, and a mention that fails before its turn starts, answer in the chat but send no email; the emails' own words are in English whatever the member writes, while Cuso answers in their language; staying in-thread in Gmail and Outlook is checked once the mail setup is live (SOKD-699); the address works only once the mail setup is live (SOKD-699). Inline images and executables are left out, and at most five files of up to 10 MB each come through; the message names the files left out. The chat folds at most the 50 newest replies of a thread. The question's numbers are counted again when the answer arrives, so a Cuso archived in between shifts them; a repeated question that fails to send is not retried.
