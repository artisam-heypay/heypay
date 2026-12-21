#!/usr/bin/env bash
# Build, deploy and initialize the HeyPay settlement escrow on a Stellar network.
#
# Usage:
#   ESCROW_ADMIN=<identity|S...> scripts/escrow-deploy.sh
#
# Environment (all optional except where noted):
#   ESCROW_NETWORK          Network name known to the Stellar CLI. Default: testnet.
#   ESCROW_DEPLOYER         CLI identity that pays for the upload and deploy.
#                           Default: heypay-deployer (created and funded with
#                           Friendbot on testnet if missing).
#   ESCROW_ADMIN            Identity name or secret key of the escrow admin. It
#                           signs initialize() and later release()/refund(), and
#                           receives released funds, so it should be the HeyPay
#                           treasury. Default: the deployer.
#   ESCROW_ASSET            Asset the escrow holds: native, or CODE:ISSUER for an
#                           issued asset such as USDC. One escrow holds one
#                           asset, so each asset needs its own deploy. The admin
#                           must already trust an issued asset, or release()
#                           cannot pay it. Default: native.
#   ESCROW_TOKEN            Stellar Asset Contract the escrow holds, when it is
#                           not the one for ESCROW_ASSET.
#   ESCROW_TIMEOUT_LEDGERS  If set, calls set_timeout() with this many ledgers.
#
# Prints the new contract ID and its Stellar Expert link. Set ESCROW_CONTRACT_ID
# (native) or ESCROW_CONTRACT_ID_<CODE> (issued asset) to that ID in .env.
set -euo pipefail

cd "$(dirname "$0")/.."

NETWORK="${ESCROW_NETWORK:-testnet}"
DEPLOYER="${ESCROW_DEPLOYER:-heypay-deployer}"
ASSET="${ESCROW_ASSET:-native}"
WASM="target/wasm32v1-none/release/escrow.wasm"

# Refuse raw Stellar secret keys or seed phrases in ESCROW_DEPLOYER so
# credentials can never enter CLI arguments (`--source-account`). Use a named
# Stellar CLI identity (keystore / --secure-store / --ledger) instead.
if [[ "$DEPLOYER" == S* && ${#DEPLOYER} -eq 56 ]] || [[ "$DEPLOYER" =~ [[:space:]] ]]; then
  echo "ESCROW_DEPLOYER must be a named Stellar CLI identity, not a raw secret key or seed phrase." >&2
  exit 1
fi

log() { printf '==> %s\n' "$*" >&2; }

# An ESCROW_ADMIN that is set but empty usually means the command that was
# meant to produce it failed. Stop instead of silently using the deployer.
if [[ -n "${ESCROW_ADMIN+set}" && -z "$ESCROW_ADMIN" ]]; then
  echo "ESCROW_ADMIN is set but empty; refusing to fall back to the deployer." >&2
  exit 1
fi
ADMIN="${ESCROW_ADMIN:-$DEPLOYER}"

# Optional guard: derive the admin public key WITHOUT passing any raw secret
# key in CLI arguments (visible to ps). Secret keys are resolved via Node's
# Stellar SDK in-process and passed to `stellar` only via STELLAR_ACCOUNT env.
resolve_admin_address() {
  local admin="$1"
  if [[ "$admin" == S* && ${#admin} -eq 56 ]]; then
    ADMIN_SECRET="$admin" node --input-type=module -e '
import { Keypair } from "@stellar/stellar-sdk";
process.stdout.write(Keypair.fromSecret(process.env.ADMIN_SECRET).publicKey());
'
  else
    stellar keys address "$admin"
  fi
}

# On mainnet, require ESCROW_EXPECT_ADMIN so a wrong admin key can never slip by.
if [[ "$NETWORK" == "mainnet" && -z "${ESCROW_EXPECT_ADMIN:-}" ]]; then
  echo "ESCROW_EXPECT_ADMIN must be set when deploying to mainnet." >&2
  exit 1
fi

# Create the default testnet deployer identity BEFORE resolving ADMIN_ADDRESS
# (since ADMIN defaults to DEPLOYER when ESCROW_ADMIN is unset).
if ! stellar keys address "$DEPLOYER" >/dev/null 2>&1; then
  if [[ "$NETWORK" != "testnet" ]]; then
    echo "Deployer identity '$DEPLOYER' does not exist; create and fund it first." >&2
    exit 1
  fi
  log "Creating and funding deployer identity '$DEPLOYER' with Friendbot"
  stellar keys generate "$DEPLOYER" --network "$NETWORK" --fund >/dev/null
fi

ADMIN_ADDRESS="$(resolve_admin_address "$ADMIN")"

# Optional guard: the admin public key this deploy must end up with.
if [[ -n "${ESCROW_EXPECT_ADMIN:-}" && "$ADMIN_ADDRESS" != "$ESCROW_EXPECT_ADMIN" ]]; then
  echo "Admin key does not match ESCROW_EXPECT_ADMIN=$ESCROW_EXPECT_ADMIN" >&2
  exit 1
fi

TOKEN="${ESCROW_TOKEN:-$(stellar contract id asset --asset "$ASSET" --network "$NETWORK")}"

log "Building the escrow contract"
stellar contract build --package escrow >/dev/null
if command -v sha256sum >/dev/null 2>&1; then
  WASM_SHA256="$(sha256sum "$WASM" | awk '{print $1}')"
else
  WASM_SHA256="$(shasum -a 256 "$WASM" | awk '{print $1}')"
fi
log "Built $WASM (sha256=$WASM_SHA256)"

log "Deploying $WASM to $NETWORK"
CONTRACT_ID="$(stellar contract deploy \
  --wasm "$WASM" \
  --source-account "$DEPLOYER" \
  --network "$NETWORK")"

# Initialize straight away so no one else can claim the admin role first.
# Pass the signer via STELLAR_ACCOUNT env (never in CLI argv).
log "Initializing: admin=$ADMIN_ADDRESS token=$TOKEN"
STELLAR_ACCOUNT="$ADMIN" stellar contract invoke \
  --id "$CONTRACT_ID" \
  --network "$NETWORK" \
  -- initialize --admin "$ADMIN_ADDRESS" --token "$TOKEN" >/dev/null

if [[ -n "${ESCROW_TIMEOUT_LEDGERS:-}" ]]; then
  log "Setting the payer self-refund timeout to $ESCROW_TIMEOUT_LEDGERS ledgers"
  STELLAR_ACCOUNT="$ADMIN" stellar contract invoke \
    --id "$CONTRACT_ID" \
    --network "$NETWORK" \
    -- set_timeout --ledgers "$ESCROW_TIMEOUT_LEDGERS" >/dev/null
fi

log "Checking the deployed admin and token"
DEPLOYED_ADMIN="$(stellar contract invoke \
  --id "$CONTRACT_ID" \
  --source-account "$DEPLOYER" \
  --network "$NETWORK" \
  --send=no \
  -- admin | tr -d '"')"
if [[ "$DEPLOYED_ADMIN" != "$ADMIN_ADDRESS" ]]; then
  echo "Deployed admin $DEPLOYED_ADMIN does not match $ADMIN_ADDRESS" >&2
  exit 1
fi

DEPLOYED_TOKEN="$(stellar contract invoke \
  --id "$CONTRACT_ID" \
  --source-account "$DEPLOYER" \
  --network "$NETWORK" \
  --send=no \
  -- token | tr -d '"')"
if [[ "$DEPLOYED_TOKEN" != "$TOKEN" ]]; then
  echo "Deployed token $DEPLOYED_TOKEN does not match $TOKEN" >&2
  exit 1
fi

EXPERT_NETWORK="$NETWORK"
[[ "$NETWORK" == "mainnet" ]] && EXPERT_NETWORK="public"

# The app looks an issued asset's escrow up by its code: ESCROW_CONTRACT_ID_USDC.
ENV_KEY="ESCROW_CONTRACT_ID"
[[ "$ASSET" != "native" ]] && ENV_KEY="ESCROW_CONTRACT_ID_${ASSET%%:*}"

echo "$ENV_KEY=$CONTRACT_ID"
echo "ESCROW_WASM_SHA256=$WASM_SHA256"
echo "https://stellar.expert/explorer/$EXPERT_NETWORK/contract/$CONTRACT_ID"
