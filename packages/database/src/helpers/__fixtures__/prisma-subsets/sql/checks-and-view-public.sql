ALTER TABLE "taskEvent"
  ADD CONSTRAINT "taskEvent_network_check"
  CHECK ("network" IS NULL OR "network" IN ('mainnet', 'preprod'));

ALTER TABLE "soko_bot_delegation"
  ADD CONSTRAINT "soko_bot_delegation_network_check"
  CHECK ("network" IS NULL OR "network" IN ('mainnet', 'preprod'));

ALTER TABLE "task_event_charge"
  ADD CONSTRAINT "task_event_charge_network_check"
  CHECK ("network" = 'mainnet');

ALTER TABLE "soko_bot_delegation_job"
  ADD CONSTRAINT "soko_bot_delegation_job_network_check"
  CHECK ("network" = 'mainnet');

CREATE VIEW "workspace_summary" AS
SELECT "id", "name" FROM "workspace";
