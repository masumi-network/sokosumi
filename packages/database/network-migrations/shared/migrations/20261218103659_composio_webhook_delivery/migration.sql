-- CreateTable
CREATE TABLE "composio_webhook_delivery" (
    "id" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "composio_webhook_delivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "composio_webhook_delivery_expiresAt_idx" ON "composio_webhook_delivery"("expiresAt");
