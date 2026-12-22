/** Says up front that a sign-up or sign-in only works for invited people. */
export function PilotNotice() {
  return (
    <p className="rounded-lg border border-outline-variant p-gutter text-body-sm text-on-surface-variant">
      HeyPay on mainnet is an invite-only pilot with small payment limits. Use the email the HeyPay
      team invited.
    </p>
  );
}
