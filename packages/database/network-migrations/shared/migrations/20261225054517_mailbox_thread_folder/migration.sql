SET lock_timeout = '5s';

-- The folder Resend keeps a thread in and since when. Null: the inbox. No
-- backfill here: the folders are only in Resend. The table is a day old, so
-- the check and the new index take milliseconds under this lock.
ALTER TABLE "mailbox_thread"
    ADD COLUMN "folder" TEXT,
    ADD COLUMN "folderAt" TIMESTAMP(3),
    ADD CONSTRAINT "mailbox_thread_folder_check" CHECK ("folder" IN ('archive', 'spam', 'trash'));

-- Counting unread threads reads "folder" too, still without visiting the table.
DROP INDEX "mailbox_thread_unread_idx";

-- CreateIndex
CREATE INDEX "mailbox_thread_unread_idx" ON "mailbox_thread"("mailboxId", "resendThreadId", "doneThrough", "folder");

RESET lock_timeout;
