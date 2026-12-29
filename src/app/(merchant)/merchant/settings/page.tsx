import type { Metadata } from "next";
import { authNotice } from "@/lib/auth-notices";
import { passwordProof } from "@/server/auth/password-proof";
import { requireRole } from "@/server/auth/sessions";
import { requireMerchant, serializeMerchant } from "@/server/merchant/service";
import { merchantReviewGate } from "@/server/merchant/review";
import { listApiKeys } from "@/server/merchant/api-keys";
import { getWebhookEndpoint, listWebhookDeliveries } from "@/server/merchant/webhooks";
import { SUPPORT_HREF } from "@/lib/support";
import { ChangePasswordForm } from "@/components/auth/ChangePasswordForm";
import { ApiKeysCard } from "@/components/merchant/ApiKeysCard";
import { SettingsForms } from "@/components/merchant/SettingsForms";
import { WebhooksCard } from "@/components/merchant/WebhooksCard";
import { Icon } from "@/components/ui";
import { LogoutButton } from "@/components/auth/LogoutButton";

export const metadata: Metadata = { title: "Settings" };

type Props = { searchParams: Promise<{ error?: string | string[] }> };

export default async function MerchantSettingsPage({ searchParams }: Props) {
  const user = await requireRole("MERCHANT");
  const { error } = await searchParams;
  const merchant = await requireMerchant(user.id);
  const [apiKeys, endpoint, deliveries] = await Promise.all([
    listApiKeys(merchant.id),
    getWebhookEndpoint(merchant.id),
    listWebhookDeliveries(merchant.id, { limit: 10 }),
  ]);

  return (
    <div className="flex flex-col gap-stack-lg">
      <h1 className="font-display text-headline-lg-mobile lg:text-headline-lg">Settings</h1>
      <SettingsForms merchant={serializeMerchant(merchant)} requiresApproval={merchantReviewGate()}>
        <ChangePasswordForm
          className="tonal-card"
          proof={await passwordProof(user.id)}
          notice={authNotice(error)}
        />
      </SettingsForms>
      <details open={apiKeys.length > 0 || endpoint !== null} className="group">
        <summary className="inline-flex min-h-11 cursor-pointer items-center gap-stack-sm rounded-lg font-display text-body-md font-bold text-primary-ink hover:underline">
          <Icon name="chevron_right" className="transition-transform group-open:rotate-90" />
          For developers (API keys and webhooks)
        </summary>
        <div className="mt-stack-md flex flex-col gap-stack-lg">
          <ApiKeysCard initial={apiKeys} />
          <WebhooksCard endpoint={endpoint} deliveries={deliveries} />
        </div>
      </details>
      <a
        href={SUPPORT_HREF}
        className="flex min-h-11 items-center justify-center gap-stack-md rounded-lg px-stack-md py-2 text-body-md font-medium text-primary-ink hover:bg-primary/5 lg:hidden"
      >
        <Icon name="support_agent" />
        Help &amp; support
      </a>
      <LogoutButton className="flex min-h-11 items-center justify-center gap-stack-md rounded-lg px-stack-md py-2 text-body-md text-error hover:bg-error/5 lg:hidden">
        <Icon name="logout" />
        Log out
      </LogoutButton>
    </div>
  );
}
