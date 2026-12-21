# Cuso got better

Who: every member of a business whose Cuso an administrator moved onto a newer Cuso version.

1. The member opens CMO after the move.
2. A small dialog over the page says "Cuso just got better" and lists, in up to four plain lines, what the newer version changed for them (the `whatsNew` lines of each version the move skipped over, newest first).
3. "Got it" (or Escape, or a tap outside) closes it. It does not come back for that member until Cuso's next move.

Expected: shown once per member per move, never to a Cuso hired on his version, never for a move back to an older version. Data, not a list of businesses: Core reads the newest audited `SET_VERSION` admin action and the member's `cmo_upgrade_seen` row (`cmoUpgradeFor` in `cmo-upgrade.service.ts`, the overview's `upgrade`).

## A note from the team

An administrator opens the Cuso under Admin, Soko Bots, Advanced and fills in "Note to the owner": a title, up to five lines and a reason. Every member of that business sees the note once, in the same dialog under its own title, the next time they open CMO. It comes before a version note and stops showing after 30 days. A newer note replaces an unread older one. Core keeps it on the audited `NOTIFY_OWNER` admin action, and closing it writes `cmo_upgrade_seen` with `note:<action id>` as the version. An administrator who closes it while impersonating a member closes it for that member.

Missing today: nothing in the dialog links to what changed; a move onto a version without `whatsNew` lines shows no dialog.
