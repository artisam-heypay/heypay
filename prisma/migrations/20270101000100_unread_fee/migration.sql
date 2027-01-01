-- A network fee a wallet paid that could not be read when its transaction was
-- recorded. The reconcile job reads it later and takes it off the balance, once.
CREATE TABLE "UnreadFee" (
    "id" TEXT NOT NULL,
    "walletId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "txHash" TEXT NOT NULL,
    "bookedXlm" DECIMAL(20,7) NOT NULL,
    "memo" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "UnreadFee_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "UnreadFee_txHash_key" ON "UnreadFee"("txHash");
CREATE INDEX "UnreadFee_resolvedAt_createdAt_idx" ON "UnreadFee"("resolvedAt", "createdAt");

ALTER TABLE "UnreadFee" ADD CONSTRAINT "UnreadFee_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "CustodialWallet"("id") ON DELETE CASCADE ON UPDATE CASCADE;
