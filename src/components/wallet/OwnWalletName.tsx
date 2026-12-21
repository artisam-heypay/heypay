"use client";
import { createContext, useContext } from "react";

/** The wallet the payer signs with here, as the screens name it. */
export type OwnWalletName = "Freighter" | "Lantern";

const OwnWalletNameContext = createContext<OwnWalletName>("Freighter");

/**
 * Names the payer's own wallet for every screen below it. The server decides
 * (server/wallet/own-wallet-name.ts), so the name is right on the first paint
 * rather than switching once the browser finds out it is inside Lantern.
 */
export function OwnWalletNameProvider({
  name,
  children,
}: {
  name: OwnWalletName;
  children: React.ReactNode;
}) {
  return <OwnWalletNameContext.Provider value={name}>{children}</OwnWalletNameContext.Provider>;
}

/** "Lantern" inside Lantern's Apps tab, otherwise "Freighter". */
export function useOwnWalletName(): OwnWalletName {
  return useContext(OwnWalletNameContext);
}
