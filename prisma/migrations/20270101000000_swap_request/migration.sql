-- A swap names the confirmation it came from, so asking twice swaps once. Swaps
-- from before this have none.
ALTER TABLE "UnconfirmedSwap" ADD COLUMN "requestId" TEXT;
CREATE UNIQUE INDEX "UnconfirmedSwap_walletId_requestId_key" ON "UnconfirmedSwap"("walletId", "requestId");
