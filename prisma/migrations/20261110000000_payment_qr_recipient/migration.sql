-- A payment can pay a QR Ph code no HeyPay merchant owns.
ALTER TABLE "Payment" ALTER COLUMN "merchantId" DROP NOT NULL;
ALTER TABLE "Payment" ADD COLUMN "qrphRaw" TEXT;
ALTER TABLE "Payment" ADD COLUMN "payeeName" TEXT;
ALTER TABLE "Payment" ADD COLUMN "payeeCity" TEXT;
