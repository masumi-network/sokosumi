SET lock_timeout = '5s';

-- When the recipient's mail server accepted an email sent from a Mailbox. Null:
-- not reported, as for every earlier email.
ALTER TABLE "mailbox_email" ADD COLUMN "deliveredAt" TIMESTAMP(3);

RESET lock_timeout;
