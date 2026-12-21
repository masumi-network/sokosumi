# 03: Formatted mail and attachments

**What to build:** a reader can open a safe formatted view of an email and download its attachments under Cuso's rules.

**Blocked by:** 02.

**Status:** ready-for-agent

**Migration:** no. **Outside settings:** none.

## Done means

- [ ] "Show formatted" renders the email's HTML sanitized with DOMPurify inside an `<iframe sandbox>` without `allow-scripts` or `allow-same-origin`, through `srcdoc`, under a CSP that allows only inline styles and `data:` images. Remote images, CSS URLs, forms, `<base>` and `<meta http-equiv>` removed; links open in a new tab with `noopener noreferrer`.
- [ ] The thread read lists attachments picked by the existing Cuso attachment rules (5 files, 10 MiB, upload type list, active types as plain text); the rest are named as not available.
- [ ] `GET /mailboxes/{id}/emails/{emailId}/attachments/{attachmentId}` checks access, that the email is in a thread of that Mailbox, and the pick, then streams from Resend with `Content-Disposition: attachment` and `nosniff`. No stored copy. Counts against the Mailbox budget.

## Test plan

- Component test with hostile fixtures: `<script>`, `onerror`, `javascript:` and `data:text/html` links, remote `<img>` and CSS `url()`, `<form>`, `<base>`, `<meta refresh>`, SVG with script. Nothing executes or fetches.
- Route tests: attachment of another Mailbox's email (404), a left-out file (404), an active type served as `text/plain`, removed roster member (after 04) gets 404.
