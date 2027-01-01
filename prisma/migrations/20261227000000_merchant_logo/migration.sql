-- A shop's logo, kept in the database: the live app has no file storage.
CREATE TABLE "MerchantLogo" (
    "merchantId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "image" BYTEA NOT NULL,

    CONSTRAINT "MerchantLogo_pkey" PRIMARY KEY ("merchantId")
);

CREATE UNIQUE INDEX "MerchantLogo_key_key" ON "MerchantLogo"("key");

ALTER TABLE "MerchantLogo" ADD CONSTRAINT "MerchantLogo_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
