import { authNotice } from "@/lib/auth-notices";
import { passwordProof } from "@/server/auth/password-proof";
import { requireRole } from "@/server/auth/sessions";
import { requireMerchant, serializeMerchant } from "@/server/merchant/service";
import { listApiKeys } from "@/server/merchant/api-keys";
import { ChangePasswordForm } from "@/components/auth/ChangePasswordForm";
import { ApiKeysCard } from "@/components/merchant/ApiKeysCard";
import { SettingsForms } from "@/components/merchant/SettingsForms";
import { Icon } from "@/components/ui";
import { LogoutButton } from "@/components/auth/LogoutButton";

type Props = { searchParams: Promise<{ error?: string | string[] }> };

export default async function MerchantSettingsPage({ searchParams }: Props) {
  const user = await requireRole("MERCHANT");
  const { error } = await searchParams;
  const merchant = await requireMerchant(user.id);
  return (
    <div className="flex flex-col gap-stack-lg">
      <h1 className="font-display text-headline-lg-mobile lg:text-headline-lg">Settings</h1>
      <SettingsForms merchant={serializeMerchant(merchant)}>
        <ChangePasswordForm
          className="tonal-card"
          proof={await passwordProof(user.id)}
          notice={authNotice(error)}
        />
      </SettingsForms>
      <ApiKeysCard initial={await listApiKeys(merchant.id)} />
      <LogoutButton className="flex min-h-11 items-center justify-center gap-stack-md rounded-lg px-stack-md py-2 text-body-md text-error hover:bg-error/5 lg:hidden">
        <Icon name="logout" />
        Log out
      </LogoutButton>
    </div>
  );
}
