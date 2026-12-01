# The Company tab keeps the organization's own records

- Status: Accepted
- Date: 2026-11-30

utxo AG keeps its legal details in a data room, its team in people's heads, holidays in a chat and the round on the Fundraising board. Patrick asked for one place per organization that holds the company's profile, team, holidays, round and data rooms: a section of its own in the sidebar, beside Work, Records and Marketing. This record fixes who sees what and how the section builds on what exists.

## Decisions

- **A sidebar section, not a page.** "Company" is a rail group with its own rows: Overview, Data rooms, Team, Holidays, Fundraising, Profile. The overview answers "where do we stand" (who is away, the round, the rooms, the profile's completeness) and links on; the profile is reference data behind its own row, not the landing page. Data rooms keep their storage and API under Drive; only their list and detail pages move under Company, so Files loses nothing but the entry point.

- **One access rule, in Core.** `resolveCompanyActor` in `apps/core/src/services/company.service.ts` reads the caller's organization role once; every `/v1/company/*` route goes through it. The owner sees everything. Admins see everything but compensation. A member sees their own Team row and their own holidays, and may change their contact and personal details there. A personal workspace has no Company and answers 404. Agents are turned away: the records are a person's.
- **The team is the organization's members, by itself.** Team lists every member of the organization with no action from anyone, like the Fundraising board lists the Investors list. `company_people` is the extension row per member, keyed by `userId` (one per workspace), made on the first write: a role, an allowance, a day away, a personal detail. A member without a row reads as name and picture from the account and nothing else; `GET /company` joins members and rows in one pass and never writes. Someone without a Sokosumi account gets an unlinked row from "Add someone without an account", and only such a row can be removed; a member leaves the team by leaving the organization. Headcount on the overview is members plus unlinked rows.
- **Compensation is the owner's alone.** `company_compensation` is a separate one-to-one table, read and written only when the role is OWNER; the people list never carries it. Personal details (date of birth, ID numbers, emergency contact) sit on the person's row, for the owner, admins and the person. Neither reaches the CLI or MCP: `GET` and `PATCH /company/people/{id}` are mapped `false` in `apps/core/agent-surface/company.json`.
- **The profile is the rooms' source.** `company_profile` holds the legal details in the same shape data rooms already store (`DataRoomCompany`), plus trading name, headcount and description. Once it exists, every data room of the workspace shows it on its Company page and the room's own `company` is read-only there, with "Edit in Company". A room's own `company` stays the fallback while no profile exists, and `GET /company` offers the newest room's `company` as a draft so nothing is typed twice. A GET never writes.
- **Holidays are records, not requests.** `company_leave` rows have a person, a date range, a kind (HOLIDAY, SICK, OTHER) and a note. No approval flow. Remaining days are the person's `allowanceDays` minus the year's holiday weekdays. The Calendar shows each day away as an all-day entry (`companyLeave`, type `leave`) for the people the viewer may see, through the same reader registry as follow-ups.
- **No second pipeline.** `company_round` holds name, target, pre-money, instrument, status and close date. What investors committed is the sum of `fundraising_prospect.committedUsd` at stage `COMMITTED`, shown with a link to `/fundraising` when the organization has Fundraising (the existing `FUNDRAISING_ORGANIZATION_IDS` gate); otherwise it reads as not tracked and no link shows.
- **Raise documents are the rooms' `Documents` folders, nothing else.** The Fundraising page lists, per data room, the files in its `Documents` folder as Files holds them, and uploads into that folder. There is no document table: Files is the source of truth for what a room holds. Compensation and holidays never flow to a room.

- **The organization page keeps the money and the knife.** Members and invitations moved to Company › Team, the name, logo, slug, website and DESIGN.md to Company › Profile. `/organization` keeps billing details, seats, spend, vendor grants, coworker access, the stand-up and deleting the organization; the account menu's Organization entry is gone. One place for who works here, one for what the company is, one for what it pays.

## Considered options

- **Profile fields as columns.** Rejected: the rooms already parse the `DataRoomCompany` JSON, so one JSON column keeps the two in step without a mapper.
- **Personal details in the compensation table.** Rejected: a member must edit their own emergency contact, and nothing a member can write may sit beside salary.
- **A second investor pipeline on the Company tab.** Rejected: ADR 0080's board over the Investors list is the pipeline; the tab adds the round and the documents and links to the board.
- **A document table with a "share to room" copy.** Built first, then dropped on Patrick's review: a list beside the rooms that did not show what the rooms held was a second truth. Files holds the files; the page reads them.

## Consequences

- Saving a profile changes every room's Company page at once; a room cannot say something different from the profile.
- Remaining days count Monday to Friday and know no public holidays; a location's calendar is a later addition on `leaveDays`.
- The agent surface gets a `company` toolset, off by default, without personal details or compensation.
