import { route, json, parseBody } from "@/lib/http";
import { assertSameOrigin } from "@/server/auth/csrf";
import { requireRole } from "@/server/auth/sessions";
import { audit } from "@/server/auth/audit";
import { captureUserEvent } from "@/server/observability/analytics";
import { badRequest } from "@/lib/errors";
import { prisma } from "@/server/db";
import { decryptSecret, encryptSecret } from "@/server/crypto/envelope";
import { settlementSchema } from "@/lib/schemas/merchant";
import { getBankName } from "@/server/merchant/banks";
import { assertNotSuspended, reviewAgain, unlessChanged } from "@/server/merchant/review";
import { serializeMerchant, getMerchantForUser } from "@/server/merchant/service";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const user = await requireRole("MERCHANT");
  const existing = await getMerchantForUser(user.id);
  assertNotSuspended(existing);
  const { bankCode, accountName, accountNumber, payoutEmail } = await parseBody(
    req,
    settlementSchema,
  );

  const bankName = getBankName(bankCode);
  if (!bankName) throw badRequest("Unsupported bank code");

  const sameAccount =
    existing.settlementBankCode === bankCode &&
    existing.accountName === accountName &&
    existing.accountNumber !== "" &&
    decryptSecret(existing.accountNumber) === accountNumber;

  const merchant = await unlessChanged(
    prisma.merchant.update({
      where: { id: existing.id, updatedAt: existing.updatedAt },
      data: {
        settlementBankCode: bankCode,
        settlementBankName: bankName,
        accountName,
        accountNumber: encryptSecret(accountNumber),
        accountNumberLast4: accountNumber.slice(-4),
        payoutEmail,
        ...(sameAccount ? {} : reviewAgain(existing.status)),
      },
    }),
  );
  await audit({ actorId: user.id, action: "merchant.settlement.set", target: merchant.id });
  // Bank code only: never the account name, number or payout email.
  captureUserEvent("merchant_settlement_saved", user, {
    merchant_id: merchant.id,
    bank_code: bankCode,
    first_time: !existing.settlementBankCode,
  });
  return json({ merchant: serializeMerchant(merchant) });
});
