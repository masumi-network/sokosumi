-- CreateEnum
CREATE TYPE "ReferenceImageReviewStatus" AS ENUM ('PENDING', 'KEPT', 'UNSURE', 'REMOVED');

SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "reference_image" ADD COLUMN     "reviewClaimedAt" TIMESTAMP(3),
ADD COLUMN     "reviewClaimedById" TEXT,
ADD COLUMN     "reviewFlags" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "reviewOrder" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "reviewPriority" INTEGER NOT NULL DEFAULT 2,
ADD COLUMN     "reviewStatus" "ReferenceImageReviewStatus" NOT NULL DEFAULT 'PENDING',
ADD COLUMN     "reviewedAt" TIMESTAMP(3),
ADD COLUMN     "reviewedById" TEXT;

-- CreateIndex
CREATE INDEX "reference_image_reviewPriority_reviewOrder_idx" ON "reference_image"("reviewPriority", "reviewOrder") WHERE ("reviewStatus" = 'PENDING');

-- CreateIndex
CREATE INDEX "reference_image_reviewStatus_reviewedAt_idx" ON "reference_image"("reviewStatus", "reviewedAt");

-- CreateIndex
CREATE INDEX "reference_image_reviewClaimedById_idx" ON "reference_image"("reviewClaimedById") WHERE ("reviewClaimedById" IS NOT NULL);

-- AddForeignKey
ALTER TABLE "reference_image" ADD CONSTRAINT "reference_image_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

RESET lock_timeout;
