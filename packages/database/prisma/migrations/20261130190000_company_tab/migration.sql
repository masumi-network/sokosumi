-- Company tab: profile, team, holidays, round and documents on a workspace
-- (docs/adr/0088-company-tab.md). Additive: new enums and empty tables only.
-- The foreign keys lock the referenced tables (workspace, user, data_room)
-- while they are added, so the timeout covers the whole file.
SET lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "CompanyLeaveKind" AS ENUM ('HOLIDAY', 'SICK', 'OTHER');

-- CreateEnum
CREATE TYPE "CompanyRoundStatus" AS ENUM ('PLANNED', 'OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "CompanyDocumentKind" AS ENUM ('DECK', 'DATA_ROOM_LINK', 'TEMPLATE', 'OTHER');

-- CreateTable
CREATE TABLE "company_profile" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "legal" JSONB NOT NULL,
    "tradingName" TEXT,
    "headcount" INTEGER,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "company_profile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "company_people" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "roleTitle" TEXT,
    "startDate" DATE,
    "employmentType" TEXT,
    "location" TEXT,
    "userId" TEXT,
    "managerId" UUID,
    "notes" TEXT,
    "allowanceDays" INTEGER,
    "email" TEXT,
    "phone" TEXT,
    "dateOfBirth" DATE,
    "idNumbers" TEXT,
    "emergencyContact" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "company_people_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "company_compensation" (
    "personId" UUID NOT NULL,
    "salary" INTEGER,
    "currency" TEXT,
    "equity" TEXT,
    "lastChangeAt" DATE,
    "history" JSONB NOT NULL DEFAULT '[]',
    "contractFileId" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "company_compensation_pkey" PRIMARY KEY ("personId")
);

-- CreateTable
CREATE TABLE "company_leave" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "personId" UUID NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "kind" "CompanyLeaveKind" NOT NULL DEFAULT 'HOLIDAY',
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "company_leave_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "company_round" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "targetUsd" INTEGER,
    "preMoneyUsd" INTEGER,
    "instrument" TEXT,
    "status" "CompanyRoundStatus" NOT NULL DEFAULT 'PLANNED',
    "closeDate" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "company_round_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "company_document" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "kind" "CompanyDocumentKind" NOT NULL DEFAULT 'OTHER',
    "fileId" UUID,
    "url" TEXT,
    "dataRoomId" UUID,
    "sharedPath" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "company_document_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "company_profile_workspaceId_key" ON "company_profile"("workspaceId");

-- CreateIndex
CREATE INDEX "company_people_workspaceId_idx" ON "company_people"("workspaceId");

-- CreateIndex
CREATE INDEX "company_people_userId_idx" ON "company_people"("userId");

-- CreateIndex
CREATE INDEX "company_leave_workspaceId_startsOn_idx" ON "company_leave"("workspaceId", "startsOn");

-- CreateIndex
CREATE INDEX "company_leave_personId_idx" ON "company_leave"("personId");

-- CreateIndex
CREATE INDEX "company_round_workspaceId_idx" ON "company_round"("workspaceId");

-- CreateIndex
CREATE INDEX "company_document_workspaceId_idx" ON "company_document"("workspaceId");

-- AddForeignKey
ALTER TABLE "company_profile" ADD CONSTRAINT "company_profile_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_people" ADD CONSTRAINT "company_people_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_people" ADD CONSTRAINT "company_people_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_people" ADD CONSTRAINT "company_people_managerId_fkey" FOREIGN KEY ("managerId") REFERENCES "company_people"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_compensation" ADD CONSTRAINT "company_compensation_personId_fkey" FOREIGN KEY ("personId") REFERENCES "company_people"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_leave" ADD CONSTRAINT "company_leave_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_leave" ADD CONSTRAINT "company_leave_personId_fkey" FOREIGN KEY ("personId") REFERENCES "company_people"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_round" ADD CONSTRAINT "company_round_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_document" ADD CONSTRAINT "company_document_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_document" ADD CONSTRAINT "company_document_dataRoomId_fkey" FOREIGN KEY ("dataRoomId") REFERENCES "data_room"("id") ON DELETE SET NULL ON UPDATE CASCADE;


RESET lock_timeout;
