SET lock_timeout = '5s';

ALTER TABLE "project"
    ADD COLUMN "cmoSiteBuilder" JSONB;

RESET lock_timeout;
