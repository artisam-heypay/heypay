-- Deposits are told apart by operation, not only by transaction.
ALTER TABLE "WalletTransaction" ADD COLUMN "stellarOpId" TEXT;
CREATE UNIQUE INDEX "WalletTransaction_stellarOpId_key" ON "WalletTransaction"("stellarOpId");
