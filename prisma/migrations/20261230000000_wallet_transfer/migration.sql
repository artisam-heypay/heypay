-- A send moves XLM or USDC out of the payer's HeyPay wallet to an address they
-- chose. Its ledger entries (what was sent, the network fee) are TRANSFER.
ALTER TYPE "WalletTxType" ADD VALUE 'TRANSFER';

-- One row per send, written with its holds just before it is sent. It is the one
-- record of what became of it: the payer's history reads it, and the reconcile
-- job looks up by its hash any send that was left open.
CREATE TABLE "WalletTransfer" (
    "id" TEXT NOT NULL,
    "walletId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "txHash" TEXT NOT NULL,
    "asset" "PaymentAsset" NOT NULL,
    "amount" DECIMAL(20,7) NOT NULL,
    "heldFeeXlm" DECIMAL(20,7) NOT NULL,
    "feeXlm" DECIMAL(20,7),
    "destination" TEXT NOT NULL,
    "memoType" TEXT,
    "memo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "outcome" TEXT,

    CONSTRAINT "WalletTransfer_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WalletTransfer_txHash_key" ON "WalletTransfer"("txHash");
-- The same confirmed review never sends twice.
CREATE UNIQUE INDEX "WalletTransfer_walletId_requestId_key" ON "WalletTransfer"("walletId", "requestId");
CREATE INDEX "WalletTransfer_resolvedAt_idx" ON "WalletTransfer"("resolvedAt");
CREATE INDEX "WalletTransfer_walletId_createdAt_idx" ON "WalletTransfer"("walletId", "createdAt");

ALTER TABLE "WalletTransfer" ADD CONSTRAINT "WalletTransfer_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "CustodialWallet"("id") ON DELETE CASCADE ON UPDATE CASCADE;
