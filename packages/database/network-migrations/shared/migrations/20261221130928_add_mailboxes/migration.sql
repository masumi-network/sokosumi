-- CreateTable
CREATE TABLE "mailbox" (
    "id" UUID NOT NULL,
    "workspaceId" UUID,
    "address" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "resendInboxId" TEXT,
    "state" TEXT NOT NULL,
    "createdByUserId" TEXT,
    "registrationReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "mailbox_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "mailbox_state_check" CHECK ("state" IN ('PROVISIONING', 'ACTIVE', 'CLOSING', 'CLOSED')),
    CONSTRAINT "mailbox_address_lower_check" CHECK ("address" = lower("address"))
);

-- CreateTable
CREATE TABLE "mailbox_member" (
    "id" UUID NOT NULL,
    "mailboxId" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "access" TEXT NOT NULL,
    "addedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mailbox_member_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "mailbox_member_access_check" CHECK ("access" IN ('read', 'reply'))
);

-- CreateTable
CREATE TABLE "mailbox_email" (
    "id" UUID NOT NULL,
    "mailboxId" UUID NOT NULL,
    "resendEmailId" TEXT NOT NULL,
    "resendThreadId" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "senderCheck" TEXT NOT NULL,
    "guard" TEXT,
    "sentByUserId" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mailbox_email_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "mailbox_email_direction_check" CHECK ("direction" IN ('inbound', 'outbound')),
    CONSTRAINT "mailbox_email_sender_check_check" CHECK ("senderCheck" IN ('verified', 'unverified', 'mismatch', 'unchecked'))
);

-- CreateIndex
CREATE UNIQUE INDEX "mailbox_address_key" ON "mailbox"("address");

-- CreateIndex
CREATE UNIQUE INDEX "mailbox_resendInboxId_key" ON "mailbox"("resendInboxId");

-- CreateIndex
CREATE INDEX "mailbox_workspaceId_state_idx" ON "mailbox"("workspaceId", "state");

-- CreateIndex
CREATE INDEX "mailbox_createdByUserId_idx" ON "mailbox"("createdByUserId");

-- CreateIndex
CREATE INDEX "mailbox_member_userId_idx" ON "mailbox_member"("userId");

-- CreateIndex
CREATE INDEX "mailbox_member_addedByUserId_idx" ON "mailbox_member"("addedByUserId");

-- CreateIndex
CREATE UNIQUE INDEX "mailbox_member_mailboxId_userId_key" ON "mailbox_member"("mailboxId", "userId");

-- CreateIndex
CREATE INDEX "mailbox_email_mailboxId_resendThreadId_idx" ON "mailbox_email"("mailboxId", "resendThreadId");

-- CreateIndex
CREATE INDEX "mailbox_email_sentByUserId_idx" ON "mailbox_email"("sentByUserId");

-- CreateIndex
CREATE UNIQUE INDEX "mailbox_email_mailboxId_resendEmailId_key" ON "mailbox_email"("mailboxId", "resendEmailId");

-- The foreign keys lock the referenced workspace and user tables.
SET lock_timeout = '5s';

-- AddForeignKey
ALTER TABLE "mailbox" ADD CONSTRAINT "mailbox_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspace"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mailbox" ADD CONSTRAINT "mailbox_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mailbox_member" ADD CONSTRAINT "mailbox_member_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "mailbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mailbox_member" ADD CONSTRAINT "mailbox_member_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mailbox_member" ADD CONSTRAINT "mailbox_member_addedByUserId_fkey" FOREIGN KEY ("addedByUserId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mailbox_email" ADD CONSTRAINT "mailbox_email_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "mailbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mailbox_email" ADD CONSTRAINT "mailbox_email_sentByUserId_fkey" FOREIGN KEY ("sentByUserId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Leaving an Organization, by any path, removes the person from its
-- Mailboxes' rosters, so rejoining restores no Mailbox access (ADR 0098).
CREATE OR REPLACE FUNCTION mailbox_member_leave_on_organization_member_delete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  DELETE FROM shared."mailbox_member" mm
  USING shared."mailbox" m, shared."workspace" w
  WHERE mm."mailboxId" = m."id"
    AND m."workspaceId" = w."id"
    AND w."organizationId" = OLD."organizationId"
    AND mm."userId" = OLD."userId";
  RETURN OLD;
END
$function$;

CREATE TRIGGER mailbox_member_leave_on_organization_member_delete AFTER DELETE ON "member" FOR EACH ROW EXECUTE FUNCTION mailbox_member_leave_on_organization_member_delete();

RESET lock_timeout;
