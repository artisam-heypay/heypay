-- AlterTable
ALTER TABLE "Payment" ADD COLUMN "merchantEmailedAt" TIMESTAMP(3);

-- Payments settled before HeyPay sent this email count as done, so none of them
-- sends one now.
UPDATE "Payment" SET "merchantEmailedAt" = COALESCE("settledAt", "updatedAt") WHERE "status" = 'SETTLED';
