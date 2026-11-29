# The owner's own chat change is the approval

When the owner (or an admin) asks Cuso in their own chat message to change the running month, that message approves the change. Core saves the new strategy version, applies it to the month's upcoming posts that have not gone out, and approves it. Cuso then names only the post changes Core made.

A change from a teammate, from a background turn (a daily run, a weekly review, an event) or from a strategy turn still waits for the owner's approval on the Strategy page.

## How Core applies it

- **Delta.** Core compares the approved calendar with the new one, entry by entry, and only for upcoming entries:
  - an entry that is gone or skipped cancels its post, and its video's copies on other networks;
  - another network or format swaps the post for a new draft;
  - another day or time moves the post (copies too);
  - other words rewrite the post: it goes back to an unwritten draft, and production writes it again;
  - a new entry on a social network adds a draft.
- **Ops.** Each change is one op in the apply log of the new version (ADR 0085's design v5). The op is written as an intent before Social is called, then as done or refused after. Social does the writes with its usual revision checks.
- **Commit.** Once every op is settled, the new version becomes the approved one, and the month's other unsent posts follow it. A post Social refuses (it went out meanwhile) is reported, never forced. Any other failure undoes the ops and leaves the version a proposal.
- **Nothing is published.** A scheduled post stays scheduled at its new time. Every other post stays a draft.

## Why

Before this, a chat change saved an unapproved version and moved no post, so "Done" was a false claim (run 01a2186c). A second approval step after the owner had already asked in plain words added nothing.

## Scope

Only versions that list the `cmo-apply-changes` skill get this (the `cmo-v28-apply` test version). Every other version keeps the approval step.

An apply that crashed with its invocation is undone by the CMO production sync (`recoverStaleCmoApplies`) once its log has not moved for ten minutes. Go back (undoing an applied change from the Strategy page) comes next.
