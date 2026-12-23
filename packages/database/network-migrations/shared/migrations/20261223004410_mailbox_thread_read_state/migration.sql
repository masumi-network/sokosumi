-- The foreign keys lock the referenced user and mailbox tables too.
SET lock_timeout = '5s';

-- Every existing Mailbox gets the time of this migration as "unreadSince", so
-- no earlier mail turns unread. In UTC like every time Prisma writes: plain
-- CURRENT_TIMESTAMP would store the session's local time.
ALTER TABLE "mailbox"
    ADD COLUMN "sharedWithEveryoneAt" TIMESTAMP(3),
    ADD COLUMN "unreadSince" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC');

-- CreateTable
CREATE TABLE "mailbox_thread_read_state" (
    "id" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "mailboxId" UUID NOT NULL,
    "resendThreadId" TEXT NOT NULL,
    "lastReadAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mailbox_thread_read_state_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mailbox_thread_read_state_mailboxId_idx" ON "mailbox_thread_read_state"("mailboxId");

-- CreateIndex
CREATE UNIQUE INDEX "mailbox_thread_read_state_userId_mailboxId_resendThreadId_key" ON "mailbox_thread_read_state"("userId", "mailboxId", "resendThreadId");

-- CreateIndex
CREATE INDEX "mailbox_thread_read_state_unread_idx" ON "mailbox_thread_read_state"("userId", "mailboxId", "resendThreadId", "lastReadAt");

-- CreateIndex
CREATE INDEX "mailbox_email_unread_idx" ON "mailbox_email"("mailboxId", "resendThreadId", "receivedAt") WHERE ("direction" = 'inbound' AND "guard" IS NULL);

-- AddForeignKey
ALTER TABLE "mailbox_thread_read_state" ADD CONSTRAINT "mailbox_thread_read_state_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mailbox_thread_read_state" ADD CONSTRAINT "mailbox_thread_read_state_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "mailbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- When the current sharing was switched on, whoever switches it: a Core from
-- before this migration does not know the column.
CREATE FUNCTION mailbox_shared_with_everyone_at()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  NEW."sharedWithEveryoneAt" := CASE WHEN NEW."sharedWithEveryone"
    THEN clock_timestamp() AT TIME ZONE 'UTC' END;
  RETURN NEW;
END
$function$;

CREATE TRIGGER mailbox_shared_with_everyone_at BEFORE UPDATE ON "mailbox" FOR EACH ROW WHEN (NEW."sharedWithEveryone" IS DISTINCT FROM OLD."sharedWithEveryone") EXECUTE FUNCTION mailbox_shared_with_everyone_at();

RESET lock_timeout;

-- When an already shared Mailbox was opened to everyone is not recorded: it
-- counts from this migration.
UPDATE "mailbox" SET "sharedWithEveryoneAt" = "unreadSince" WHERE "sharedWithEveryone" AND "sharedWithEveryoneAt" IS NULL;
