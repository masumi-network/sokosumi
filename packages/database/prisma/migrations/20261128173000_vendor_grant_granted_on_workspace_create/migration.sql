-- Records grants Sokosumi makes itself when a workspace is created, so the
-- app can say so. Existing rows stay false: their origin was not recorded.
SET lock_timeout = '5s';
ALTER TABLE "vendor_grant" ADD COLUMN "grantedOnWorkspaceCreate" BOOLEAN NOT NULL DEFAULT false;
RESET lock_timeout;
