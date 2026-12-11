# Emailing Cuso

1. A member of the business emails `cuso@sokosumi.com` (later `cuso@cmo.xyz`) from the address of their verified account.
2. Core checks who wrote (aligned DKIM, verified account, a member of a business with one Cuso) and posts the email in Cuso's shared chat as that member's own message: the subject and what they wrote, without the quoted history, and their attached files as links.
3. Cuso answers it in the chat like any message from them. Their next email in the same thread lands under the first one, and Cuso's answers with it.
4. Cuso's answer goes back as an email in the same thread, from `Cuso <cuso@sokosumi.com>` (`CUSO_EMAIL_FROM`): his words, an "Open in CMO.XYZ" link to his chat and the CMO.XYZ by Sumico, Inc. footer. Replying to it continues the thread. A reply that failed, stopped or hit the usage limit sends the words the chat shows; an answer that stayed silent sends nothing, and a thread gets at most ten replies an hour.

**Expected:** the member gets Cuso's answer by email in the same thread and can keep replying. Everyone in the business sees the conversation in the chat. An emailed change that needs approval is prepared and waits on the Strategy page; an email never approves anything. A paused or out-of-credits Cuso answers with the words the chat shows.

**Missing today:** a paused or out-of-credits Cuso, and a mention that fails before its turn starts, answer in the chat but send no email; the email's own words are in English whatever the member writes, while Cuso answers in their language; staying in-thread in Gmail and Outlook is checked once the mail setup is live (SOKD-699); the chat does not mark the message "by email" yet; a member with several Cusos is not yet asked which business; the address works only once the mail setup is live (SOKD-699). Inline images and executables are left out, and at most five files of up to 10 MB each come through; the message names the files left out.
