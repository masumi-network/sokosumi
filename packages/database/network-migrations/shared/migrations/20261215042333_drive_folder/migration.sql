-- A row per Drive folder. A new table: no existing row changes, and nothing
-- reads it yet. Only the foreign key locks workspace: wait at most 5 s, then fail.
SET lock_timeout = '5s';

-- CreateTable
CREATE TABLE "drive_folder" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "workspaceId" UUID NOT NULL,
    "sourceScope" "FileSourceScope" NOT NULL,
    "ownerId" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "createdByUserId" TEXT,

    CONSTRAINT "drive_folder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "drive_folder_workspaceId_idx" ON "drive_folder"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "drive_folder_sourceScope_ownerId_path_key" ON "drive_folder"("sourceScope", "ownerId", "path");

-- AddForeignKey
ALTER TABLE "drive_folder" ADD CONSTRAINT "drive_folder_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

RESET lock_timeout;
