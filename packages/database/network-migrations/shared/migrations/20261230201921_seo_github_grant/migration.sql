SET lock_timeout = '5s';

-- CreateTable
CREATE TABLE "seo_github_grant" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "auditId" UUID NOT NULL,
    "integrationId" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "accountBinding" TEXT NOT NULL,
    "repository" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,

    CONSTRAINT "seo_github_grant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "seo_github_grant_auditId_key" ON "seo_github_grant"("auditId");

-- CreateIndex
CREATE INDEX "seo_github_grant_integrationId_idx" ON "seo_github_grant"("integrationId");

-- AddForeignKey
ALTER TABLE "seo_github_grant" ADD CONSTRAINT "seo_github_grant_auditId_fkey" FOREIGN KEY ("auditId") REFERENCES "seo_audit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seo_github_grant" ADD CONSTRAINT "seo_github_grant_integrationId_fkey" FOREIGN KEY ("integrationId") REFERENCES "soko_bot_integration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

RESET lock_timeout;
