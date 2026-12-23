-- The pause of new emails reads only failed emails. Build without blocking
-- email writes. Keep this in its own migration.
CREATE INDEX CONCURRENTLY "mailbox_email_delivery_problem_idx" ON "mailbox_email"("mailboxId", "deliveryProblemAt") WHERE ("deliveryProblem" IS NOT NULL);
