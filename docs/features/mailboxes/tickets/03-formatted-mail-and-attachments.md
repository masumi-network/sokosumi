# 03: Formatted mail and attachments

**What to build:** a roster member opens a safe formatted view of an email and downloads its attachments, inline images included, under Cuso's rules.

**Blocked by:** 02.

**Status:** ready-for-agent

**Migration:** no. **Outside settings:** none.

## Done means

- [ ] "Show formatted": DOMPurify plus the CSS rules of spec T10 (no `<style>`, `<link>`, `<meta>`, `<base>`, `<form>`, SVG or media, no `srcset`, no declarations with `url(`, `image-set(`, `@import`, `expression(`; links `http(s)` and `mailto` only). Rendered in `<iframe sandbox="allow-popups allow-popups-to-escape-sandbox">` through `srcdoc`; the wrapper's CSP `default-src 'none'; style-src 'unsafe-inline'; img-src data:` comes before any content.
- [ ] The thread read lists attachments picked by Cuso's rules, with inline images listed as downloads under the same rules; the rest are named.
- [ ] `GET /mailboxes/{id}/threads/{threadId}/emails/{emailId}/attachments/{attachmentId}`: predicate, then the inbox-scoped thread read (or its cache) returned that email id for this inbox, the email lists the attachment, the pick allows it. Streams the provider body with a 10 MiB cap, `Content-Disposition: attachment` with a sanitized RFC 5987 filename, `nosniff`, `no-store`. No stored copy; no provider URL in any response. Counts against the Mailbox window.

## Test plan

- Component test with hostile fixtures: `<script>`, event handlers, `javascript:` and `data:` links, remote `<img>`, `srcset`, `<style>` with `@import`, `style="background:url(…)"`, `image-set`, `<form>`, `<base>`, `<meta refresh>`, SVG with `<image href>` and script, `<video poster>`.
- `*.browser.test.*` in Chromium and WebKit: rendering every fixture makes zero network requests; a link opens a new tab.
- Route tests: attachment of another Mailbox's email (404), email of another thread (404), left-out file (404), active type as `text/plain`, filename with `../` and control characters, oversize stream aborted, removed roster member (404).
