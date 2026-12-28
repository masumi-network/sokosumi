# Mailboxes migration: failure recovery and rollback

`packages/database/network-migrations/shared/migrations/20261221130928_add_mailboxes/migration.sql` creates `mailbox`, `mailbox_member` and `mailbox_email` with their indexes, adds the foreign keys under a 5-second lock timeout, and adds the `member`-delete trigger `mailbox_member_leave_on_organization_member_delete`. Its `CREATE` statements carry no `IF NOT EXISTS`, so the file cannot simply run again over a partial result.

## A failed deploy

A migration file is not one transaction ([migrations.md](../../agents/migrations.md)): statements before the failing one stay applied, and the deploy stops at `P3009`. The likely failure is `55P03` on a foreign key, when `workspace`, `user` or `member` stays locked for 5 seconds.

1. Check which objects exist in the `shared` schema: the three tables, the function and the trigger.
2. No Mailbox exists before the first registration, so the partial objects hold no data. Undo them in reverse order:

   ```sql
   DROP TRIGGER IF EXISTS mailbox_member_leave_on_organization_member_delete ON shared."member";
   DROP FUNCTION IF EXISTS shared.mailbox_member_leave_on_organization_member_delete();
   DROP TABLE IF EXISTS shared."mailbox_email", shared."mailbox_member", shared."mailbox";
   ```

3. Mark the migration rolled back with `pnpm prisma:deploy:network reconcile ... --rolled-back 20261221130928_add_mailboxes` ([lock timeouts](../../agents/migrations.md#lock-timeouts)), then deploy again at a quieter time.

## Rolling back the application

Revert the application, not the schema. Code without Mailboxes never reads the three tables. The trigger keeps removing roster rows when someone leaves an Organization, which is still correct. Never drop the tables after a registration: the rows hold the roster and the address tombstones that stop an address from being reused (spec T13). Deploying the feature again needs no migration.

## `sharedWithEveryone`

`20261222105732_mailbox_shared_with_everyone` adds one column with a constant default under a 5-second lock timeout. It is a single statement: after `55P03` nothing is applied, so mark it rolled back and deploy again. Code from before the column ignores it, so an application rollback closes a shared Mailbox to its roster. Deploying the feature again reopens it to everyone.

## Unread state

`20261223004410_mailbox_thread_read_state` adds `mailbox."sharedWithEveryoneAt"` and `mailbox."unreadSince"`, creates `mailbox_thread_read_state` and `mailbox_email_unread_idx`, adds the trigger `mailbox_shared_with_everyone_at`, and stamps every already shared Mailbox with the time the migration ran. Building the index blocks writes to `mailbox_email` while it runs. After a failure, undo what was applied; it holds no more than who read what:

```sql
DROP TRIGGER IF EXISTS mailbox_shared_with_everyone_at ON shared."mailbox";
DROP FUNCTION IF EXISTS shared.mailbox_shared_with_everyone_at();
DROP INDEX IF EXISTS shared."mailbox_email_unread_idx";
DROP TABLE IF EXISTS shared."mailbox_thread_read_state";
ALTER TABLE shared."mailbox" DROP COLUMN IF EXISTS "sharedWithEveryoneAt", DROP COLUMN IF EXISTS "unreadSince";
```

Then mark it rolled back and deploy again. Code from before it ignores all of this, so roll back the application, not the schema. The trigger stamps every sharing, also one that older code switches on.

## Delivery problems

Three migrations, none of which blocks reads or writes of `mailbox_email` for longer than a catalog change:

1. `20261223115050_mailbox_delivery_problem` adds the nullable `deliveryProblem`, `deliveryProblemAt` and `deliveryProblemRecipient`, and the check `mailbox_email_delivery_problem_check` as `NOT VALID`.
2. `20261223115051_mailbox_delivery_problem_validate` validates the check while reads and writes go on.
3. `20261223115052_mailbox_delivery_problem_index` builds the partial index `mailbox_email_delivery_problem_idx` concurrently.

After a failure, undo only what the failed migration did, mark it rolled back and deploy again. The second needs no undo. For the third, first check in `pg_stat_activity` that the build has stopped.

```sql
-- The first:
ALTER TABLE shared."mailbox_email" DROP COLUMN IF EXISTS "deliveryProblem", DROP COLUMN IF EXISTS "deliveryProblemAt", DROP COLUMN IF EXISTS "deliveryProblemRecipient";
-- The third:
DROP INDEX CONCURRENTLY IF EXISTS shared."mailbox_email_delivery_problem_idx";
```

Code from before them ignores the columns, so roll back the application, not the schema.

## Recipients

`20261224091201_mailbox_email_recipient` creates the empty table `mailbox_email_recipient`. Its foreign key locks `mailbox_email` for a catalog change, for which it waits at most 5 seconds. After a failure, undo it, mark it rolled back and deploy again:

```sql
DROP TABLE IF EXISTS shared."mailbox_email_recipient";
```

Code from before it ignores the table, so roll back the application, not the schema. While that code runs, failures recorded only in the table do not count toward the pause or show in a thread.

## Forwards

`20261224114900_mailbox_email_kind` adds the nullable `mailbox_email."kind"` and the check `mailbox_email_kind_check` as `NOT VALID`, waiting at most 5 seconds for its lock. `20261224114901_mailbox_email_kind_validate` validates the check while reads and writes go on. After a failure, mark it rolled back and deploy again; only the first can need an undo:

```sql
ALTER TABLE shared."mailbox_email" DROP COLUMN IF EXISTS "kind";
```

Code from before them ignores the column, so roll back the application, not the schema. That code treats a forward as an answer, so it may warn once more than needed.

## Assign and done

`20261224152024_mailbox_thread` creates the empty table `mailbox_thread` with its indexes. Its foreign keys lock `mailbox` and `user` for a catalog change, for which each waits at most 5 seconds. After a failure, undo it, mark it rolled back and deploy again:

```sql
DROP TABLE IF EXISTS shared."mailbox_thread";
```

Code from before it ignores the table, so roll back the application, not the schema. While that code runs, done threads look open and count as unread again, and a Mailbox it closes or disconnects keeps its rows, which hold only ids and times.

## Internal notes

`20261224213843_mailbox_thread_note` creates the empty table `mailbox_thread_note` with its indexes. Its foreign keys lock `mailbox` and `user` for a catalog change, for which each waits at most 5 seconds. After a failure, undo it, mark it rolled back and deploy again:

```sql
DROP TABLE IF EXISTS shared."mailbox_thread_note";
```

Once people have written notes, dropping the table destroys them. Code from before it ignores the table, so roll back the application, not the schema. While that code runs, a Mailbox it closes or disconnects keeps its notes, which are text people wrote: delete the rows of `CLOSED` Mailboxes afterwards.

## Folders

`20261225054517_mailbox_thread_folder` adds `folder` and `folderAt` to `mailbox_thread`, with a check on the folder's name, and builds `mailbox_thread_unread_idx` again with `folder` in it. It waits at most 5 seconds for each lock. After a failure, undo it, mark it rolled back and deploy again:

```sql
DROP INDEX IF EXISTS shared."mailbox_thread_unread_idx";
ALTER TABLE shared."mailbox_thread"
    DROP CONSTRAINT IF EXISTS "mailbox_thread_folder_check",
    DROP COLUMN IF EXISTS "folder",
    DROP COLUMN IF EXISTS "folderAt";
CREATE INDEX "mailbox_thread_unread_idx" ON shared."mailbox_thread"("mailboxId", "resendThreadId", "doneThrough");
```

Code from before it ignores the columns, so roll back the application, not the schema. While that code runs, archived threads are listed and threads outside the inbox count as unread again.

The migration fills nothing, since only Resend knows the folders. Threads that left the inbox before the release keep counting as unread until an operator runs `apps/core/scripts/mailbox-fill-folders.mts` once after the deploy, first with `--dry-run`. It reads from Resend, writes only `folder` and `folderAt`, and can be repeated. No deploy, job or script calls it.

## Saved drafts

`20261225120000_mailbox_saved_draft` creates the empty table `mailbox_saved_draft` with its indexes. Its foreign keys lock `mailbox` and `user` for a catalog change, for which each waits at most 5 seconds. After a failure, undo it, mark it rolled back and deploy again:

```sql
DROP TABLE IF EXISTS shared."mailbox_saved_draft";
```

Once people have saved drafts, dropping the table loses who writes them; the drafts themselves stay in Resend. Code from before it ignores the table, so roll back the application, not the schema. While that code runs, nobody is told about a draft someone else writes, and a Mailbox it closes or disconnects keeps its rows, which hold only ids and times.

## New-mail alerts

`20261225210000_mailbox_new_mail_subscription` creates the empty table `mailbox_new_mail_subscription` with its indexes. Its foreign keys lock `mailbox` and `member` for a catalog change, for which each waits at most 5 seconds. After a failure, undo it, mark it rolled back and deploy again:

```sql
DROP TABLE IF EXISTS shared."mailbox_new_mail_subscription";
```

Code from before it ignores the table, so roll back the application, not the schema. While that code runs, new mail alerts nobody, and who loses access to a Mailbox but stays in the Organization keeps their switch. It alerts nobody without access, but is still on if they are added again.
