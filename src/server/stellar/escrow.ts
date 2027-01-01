import "server-only";
import { createHash } from "node:crypto";
import { Keypair, rpc, type Transaction } from "@stellar/stellar-sdk";
import {
  basicNodeSigner,
  SentTransaction,
  type AssembledTransaction,
  type Result,
} from "@stellar/stellar-sdk/contract";
import { Decimal } from "@/lib/money";
import type { PaymentAsset } from "@/lib/assets";
import { withRetry } from "@/lib/retry";
import { decryptSecret } from "@/server/crypto/envelope";
import { Client, Error as ContractErrors, type Job } from "./escrow-bindings";
import { resolveStellarAsset } from "./assets";
import { escrowContractEnvKey, escrowContractId } from "./escrow-config";
import { getNetworkPassphrase, isMainnet } from "./horizon";

/** The escrow contract's `Error` enum, by name. */
export type EscrowErrorCode =
  | "AlreadyInitialized"
  | "NotInitialized"
  | "JobExists"
  | "JobNotFound"
  | "NotHeld"
  | "InvalidAmount"
  | "DeadlineNotReached"
  | "InvalidTimeout";

/**
 * The contract rejected the call (found at simulation, before anything is
 * sent). `JobExists` on deposit and `NotHeld` on release/refund mean the job
 * was already handled, so a rerun of the settle job can treat them as done.
 */
export class EscrowContractError extends Error {
  constructor(
    readonly method: string,
    readonly code: EscrowErrorCode,
  ) {
    super(`Escrow ${method} rejected by the contract: ${code}`);
    this.name = "EscrowContractError";
  }
}

/** The transaction was signed and did not succeed, or (`UNKNOWN`) was not seen to. */
export class EscrowTxFailedError extends Error {
  constructor(
    readonly method: string,
    readonly txHash: string,
    readonly status: string,
  ) {
    super(`Escrow ${method} transaction ${txHash} ended with status ${status}`);
    this.name = "EscrowTxFailedError";
  }
}

/**
 * The network did not take the signed transaction, so it can never land.
 * `TRY_AGAIN_LATER` is what it answers while an earlier transaction from the same
 * account is still on its way: two payments that finish together both need the
 * treasury to sign, and the second one is turned away.
 */
export class EscrowNotSentError extends Error {
  constructor(
    readonly method: string,
    readonly status: string,
  ) {
    super(`Escrow ${method} was not taken by the network: ${status}`);
    this.name = "EscrowNotSentError";
  }
}

/**
 * Whether a failed escrow call is known to have moved nothing: the contract
 * rejected it, the network did not take it, or it failed in a ledger. Any other
 * error leaves a transaction that may still land.
 */
export function escrowCallMovedNothing(err: unknown): boolean {
  return (
    err instanceof EscrowContractError ||
    err instanceof EscrowNotSentError ||
    (err instanceof EscrowTxFailedError && err.status === "FAILED")
  );
}

export type EscrowJobStatus = "Held" | "Released" | "Refunded";

export type EscrowJob = {
  from: string;
  /** In the escrow token's units (XLM or USDC), not stroops. */
  amount: Decimal;
  deadlineLedger: number;
  status: EscrowJobStatus;
};

export interface EscrowService {
  /**
   * Locks `amount` from the payer's custodial wallet under `jobId`. `beforeSend`
   * gets the signed transaction's hash before anything is sent, so the caller can
   * write it down; when it throws, nothing is sent.
   */
  deposit(input: {
    jobId: Buffer;
    encryptedSecret: string;
    amount: Decimal;
    beforeSend: (txHash: string) => Promise<void>;
  }): Promise<{ txHash: string }>;
  /**
   * Admin: pays a held job to the treasury after a successful payout. The treasury's
   * calls take turns, so `stillWanted` is asked when this one's turn has come; on a no
   * nothing is sent and the answer is null.
   */
  release(jobId: Buffer, stillWanted?: () => Promise<boolean>): Promise<{ txHash: string } | null>;
  /** Admin: returns a held job to the payer after a failed payout. */
  refund(jobId: Buffer): Promise<{ txHash: string }>;
  /**
   * Payer: takes a held job back once its deadline ledger has been reached,
   * signed by the payer's custodial wallet. The admin plays no part.
   */
  refundAfterTimeout(input: {
    jobId: Buffer;
    encryptedSecret: string;
  }): Promise<{ txHash: string }>;
  /**
   * The job as stored on-chain, or null if it was never deposited. With `asOf`, a
   * missing job read from a ledger older than that one is an error, not null: the
   * RPC server that answered is behind, and the job may be in a later ledger.
   */
  getJob(jobId: Buffer, opts?: { asOf: number }): Promise<EscrowJob | null>;
  /** The contract address of the one token this instance holds. */
  getToken(): Promise<string>;
  /** The payer self-refund window new deposits get, in ledgers. */
  getTimeout(): Promise<number>;
  /** Admin: changes that window. Jobs already held keep their deadline. */
  setTimeout(ledgers: number): Promise<{ txHash: string }>;
  /** The network's latest ledger, to compare with a job's deadline ledger. */
  getLatestLedger(): Promise<number>;
  /** The newest ledger the RPC server knows of, and when it closed. */
  getLastClosedLedger(): Promise<{ sequence: number; closedAt: Date }>;
  /**
   * The XLM fee a successful escrow transaction actually charged its source
   * (Soroban resource fee included, after the refund of unused resources), or
   * null when the RPC no longer has the transaction or it did not succeed.
   */
  getFeeCharged(txHash: string): Promise<Decimal | null>;
}

// Matches the wallet's transaction lifetime; also bounds how long we poll
// getTransaction after sending.
export const TX_TIMEOUT_SECONDS = 180;
const STROOPS_PER_UNIT = new Decimal(10_000_000);

/** A payment's escrow job id: `sha256(payment.id)`, the contract's `BytesN<32>`. */
export function escrowJobId(paymentId: string): Buffer {
  return createHash("sha256").update(paymentId).digest();
}

/** Converts a token amount to stroops, refusing anything below 1 stroop. */
export function toStroops(amount: Decimal): bigint {
  const stroops = amount.times(STROOPS_PER_UNIT);
  if (!stroops.isInteger() || stroops.lte(0)) {
    throw new Error(`Escrow amount must be positive with at most 7 decimals, got ${amount}`);
  }
  return BigInt(stroops.toFixed(0));
}

function fromStroops(stroops: bigint): Decimal {
  return new Decimal(stroops.toString()).div(STROOPS_PER_UNIT);
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

let defaultServer: rpc.Server | null = null;

function getSorobanRpc(): rpc.Server {
  if (!defaultServer) {
    const url = requireEnv("SOROBAN_RPC_URL").trim();
    if (isMainnet()) {
      if (!url.startsWith("https://")) {
        throw new Error("SOROBAN_RPC_URL must use https:// on Stellar mainnet");
      }
      let host = "";
      try {
        host = new URL(url).hostname.toLowerCase();
      } catch {
        throw new Error("SOROBAN_RPC_URL is not a valid URL");
      }
      if (host.includes("testnet") || host.includes("futurenet")) {
        throw new Error(`SOROBAN_RPC_URL (${host}) points to a test network on Stellar mainnet`);
      }
    }
    defaultServer = new rpc.Server(url, { allowHttp: url.startsWith("http://") });
  }
  return defaultServer;
}

export function __resetSorobanRpcForTests(): void {
  defaultServer = null;
}

/**
 * What the network said to a transaction it was handed: `accepted` (queued, or
 * already known), `rejected` with the network's result code (it will not run as
 * it is, and nothing moved), or `busy` (not taken for now; ask again).
 */
export type SendOutcome =
  { status: "accepted" } | { status: "rejected"; code: string } | { status: "busy" };

/**
 * Hands the network a transaction someone else signed: the escrow deposit of a
 * payer who signs with their own wallet. No key of HeyPay's is involved, and
 * the transaction is sent exactly as it came.
 */
export async function sendSignedTransaction(
  tx: Transaction,
  server: rpc.Server = getSorobanRpc(),
): Promise<SendOutcome> {
  const sent = await server.sendTransaction(tx);
  if (sent.status === "PENDING" || sent.status === "DUPLICATE") return { status: "accepted" };
  if (sent.status === "TRY_AGAIN_LATER") return { status: "busy" };
  return { status: "rejected", code: sent.errorResult?.result().switch().name ?? "unknown" };
}

/** How a transaction the network accepted ended, or that it has no result for it. */
export type SentTransactionResult = "SUCCESS" | "FAILED" | "NOT_FOUND";

const RESULT_POLL_MS = 1000;

/**
 * Waits for a transaction the network accepted to end, asking about once a
 * second until `giveUpAt` (ms). Pass a moment after the transaction's last
 * valid second: one the network still has no result for by then never ran.
 */
export async function awaitSentTransaction(
  txHash: string,
  giveUpAt: number,
  server: rpc.Server = getSorobanRpc(),
): Promise<SentTransactionResult> {
  for (;;) {
    const { status } = await server.getTransaction(txHash);
    if (status === rpc.Api.GetTransactionStatus.SUCCESS) return "SUCCESS";
    if (status === rpc.Api.GetTransactionStatus.FAILED) return "FAILED";
    if (Date.now() >= giveUpAt) return "NOT_FOUND";
    await new Promise((resolve) => setTimeout(resolve, RESULT_POLL_MS));
  }
}

const CONTRACT_ERROR_PATTERN = /Error\(Contract, #(\d+)\)/;
const CONTRACT_ERROR_NAMES: Record<number, { message: string }> = ContractErrors;

/**
 * Turns a simulated `Result::Err` into a typed error. The SDK fills error
 * messages from the enum's doc comments, which the contract does not have, so
 * the name comes from the numeric code in the simulation error instead.
 */
function contractError(method: string, tx: AssembledTransaction<unknown>): Error {
  const sim = tx.simulation;
  const raw = sim && "error" in sim ? sim.error : "";
  const code = CONTRACT_ERROR_NAMES[Number(CONTRACT_ERROR_PATTERN.exec(raw)?.[1])]?.message;
  return code
    ? new EscrowContractError(method, code as EscrowErrorCode)
    : new Error(`Escrow ${method} failed: ${raw || "unknown contract error"}`);
}

/**
 * The answer of an RPC that did not take a transaction, or null for any other
 * error. The SDK throws `SendFailed` for every answer but PENDING, and one of them,
 * DUPLICATE, means the network already has it. The answer is only in the message.
 */
function turnedAwayWith(err: unknown): string | null {
  if (!(err instanceof SentTransaction.Errors.SendFailed)) return null;
  return /"status":\s*"(ERROR|TRY_AGAIN_LATER)"/.exec(err.message)?.[1] ?? null;
}

/**
 * Asks the RPC to build and simulate a call. Nothing is sent by that, so one that
 * is busy or does not answer is asked again. The SDK throws a JSON-RPC error as a
 * plain object; it becomes an Error here, so what the RPC said is not lost.
 */
function askRpc<T>(ask: () => Promise<T>): Promise<T> {
  return withRetry(
    () =>
      ask().catch((err: unknown) => {
        if (err instanceof Error) throw err;
        throw new Error(`Stellar RPC: ${(err as { message?: string } | null)?.message ?? err}`);
      }),
    { baseMs: 500, label: "escrow.askRpc" },
  );
}

/** The longest one treasury call holds up the next. Landing normally takes a ledger or two. */
const ADMIN_TURN_MS = 30_000;
let adminLine: Promise<unknown> = Promise.resolve();

/**
 * Runs the treasury's contract calls one after another. It signs the release or
 * refund of every payment, and the network keeps one waiting transaction per
 * account: of two sent together, only one lands. A call that takes longer than its
 * turn goes on by itself, so one that never answers cannot stop the others.
 */
function inAdminTurn<T>(call: () => Promise<T>): Promise<T> {
  const done = adminLine.then(call);
  adminLine = adminLine.then(() => {
    const turnOver = new Promise((resolve) => setTimeout(resolve, ADMIN_TURN_MS).unref());
    return Promise.race([done.catch(() => undefined), turnOver]);
  });
  return done;
}

export function createEscrowService(
  options: {
    server?: rpc.Server;
    /** Default: ESCROW_CONTRACT_ID. A function is read on each call. */
    contractId?: string | (() => string);
    networkPassphrase?: string;
    /** Envelope-encrypted admin secret. Default: HEYPAY_TREASURY_SECRET_ENC. */
    adminEncryptedSecret?: string;
  } = {},
): EscrowService {
  const server = () => options.server ?? getSorobanRpc();
  const net = () => options.networkPassphrase ?? getNetworkPassphrase();
  const contractId = () =>
    typeof options.contractId === "function"
      ? options.contractId()
      : (options.contractId ?? requireEnv("ESCROW_CONTRACT_ID"));
  const adminSecret = () =>
    options.adminEncryptedSecret ?? requireEnv("HEYPAY_TREASURY_SECRET_ENC");

  /** A contract client whose calls are sourced and signed by `keypair`. */
  function clientFor(keypair: Keypair | null): Client {
    const srv = server();
    return new Client({
      contractId: contractId(),
      networkPassphrase: net(),
      rpcUrl: srv.serverURL.toString(),
      server: srv,
      errorTypes: ContractErrors,
      ...(keypair && {
        publicKey: keypair.publicKey(),
        ...basicNodeSigner(keypair, net()),
      }),
    });
  }

  /**
   * Simulate (done by the client on build) → reject contract errors → prepare
   * and sign → send → poll getTransaction until it lands.
   */
  async function submit(
    method: string,
    encryptedSecret: string,
    build: (client: Client) => Promise<AssembledTransaction<Result<unknown>>>,
    beforeSend?: (txHash: string) => Promise<void>,
  ): Promise<{ txHash: string }> {
    // Decrypt only here, in-memory; the secret never leaves this scope.
    const keypair = Keypair.fromSecret(decryptSecret(encryptedSecret));
    const tx = await askRpc(() => build(clientFor(keypair)));
    if (tx.result.isErr()) {
      throw contractError(method, tx);
    }
    // force: every escrow write is a state change; never let the client skip
    // sending because it misjudged the call as read-only.
    await tx.sign({ force: true });
    const signedHash = tx.signed!.hash().toString("hex");
    await beforeSend?.(signedHash);
    const sent = await tx.send().catch((err: unknown) => {
      // Turned away by the RPC: it cannot land. Any other error (no answer to the
      // send, or none while waiting) leaves a transaction that still may, so the
      // caller gets its hash to look it up by.
      const answer = turnedAwayWith(err);
      if (answer) throw new EscrowNotSentError(method, answer);
      throw new EscrowTxFailedError(method, signedHash, "UNKNOWN");
    });
    const txHash = sent.sendTransactionResponse?.hash ?? "";
    const status = sent.getTransactionResponse?.status ?? "UNKNOWN";
    if (status !== rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new EscrowTxFailedError(method, txHash, status);
    }
    return { txHash };
  }

  const txOptions = { timeoutInSeconds: TX_TIMEOUT_SECONDS };

  return {
    deposit({ jobId, encryptedSecret, amount, beforeSend }) {
      const stroops = toStroops(amount);
      return submit(
        "deposit",
        encryptedSecret,
        (client) =>
          client.deposit(
            { job_id: jobId, from: client.options.publicKey!, amount: stroops },
            txOptions,
          ),
        beforeSend,
      );
    },

    release(jobId, stillWanted) {
      return inAdminTurn(async () => {
        if (stillWanted && !(await stillWanted())) return null;
        return submit("release", adminSecret(), (client) =>
          client.release({ job_id: jobId }, txOptions),
        );
      });
    },

    refund(jobId) {
      return inAdminTurn(async () =>
        submit("refund", adminSecret(), (client) => client.refund({ job_id: jobId }, txOptions)),
      );
    },

    refundAfterTimeout({ jobId, encryptedSecret }) {
      return submit("refund_after_timeout", encryptedSecret, (client) =>
        client.refund_after_timeout({ job_id: jobId }, txOptions),
      );
    },

    async getToken() {
      const tx = await clientFor(null).token();
      if (tx.result.isErr()) throw contractError("token", tx);
      return tx.result.unwrap();
    },

    async getTimeout() {
      return (await askRpc(() => clientFor(null).timeout())).result;
    },

    setTimeout(ledgers) {
      return inAdminTurn(async () =>
        submit("set_timeout", adminSecret(), (client) =>
          client.set_timeout({ ledgers }, txOptions),
        ),
      );
    },

    async getLatestLedger() {
      return (await server().getLatestLedger()).sequence;
    },

    async getLastClosedLedger() {
      const { sequence, closeTime } = await server().getLatestLedger();
      const closedAt = new Date(Number(closeTime) * 1000);
      if (Number.isNaN(closedAt.getTime())) throw new Error("the latest ledger has no close time");
      return { sequence, closedAt };
    },

    async getJob(jobId, opts) {
      const tx = await clientFor(null).get_job({ job_id: jobId });
      if (tx.result.isErr()) {
        const err = contractError("get_job", tx);
        if (!(err instanceof EscrowContractError && err.code === "JobNotFound")) throw err;
        const readAt = tx.simulation?.latestLedger;
        if (opts && !(readAt !== undefined && readAt >= opts.asOf)) {
          throw new Error(`Escrow job was read at ledger ${readAt}, before ledger ${opts.asOf}`);
        }
        return null;
      }
      const job: Job = tx.result.unwrap();
      return {
        from: job.from,
        amount: fromStroops(job.amount),
        deadlineLedger: job.deadline_ledger,
        status: job.status.tag,
      };
    },

    async getFeeCharged(txHash) {
      const res = await server().getTransaction(txHash);
      if (res.status !== rpc.Api.GetTransactionStatus.SUCCESS) return null;
      return fromStroops(BigInt(res.resultXdr.feeCharged().toString()));
    },
  };
}

/**
 * The escrow instance that holds `asset`. Each instance holds one token, so a
 * USDC job lives in a different contract from an XLM one, and every call for a
 * payment goes through here with that payment's asset. Throws when the asset
 * has no escrow; a missing contract ID fails the first call that needs it.
 */
export function escrowFor(asset: PaymentAsset): EscrowService {
  const key = escrowContractEnvKey(asset);
  if (!key) throw new Error(`No escrow holds ${asset}`);
  return createEscrowService({
    contractId: () => {
      const id = escrowContractId(asset);
      if (!id) throw new Error(`${key} is not set`);
      return id;
    },
  });
}

// An instance's token is set once, by `initialize`, so a match is kept for good.
const confirmedTokens = new Set<string>();

/**
 * Whether `asset`'s escrow instance holds `asset`. An instance holds the one
 * token it was initialized with, so a contract ID set under the wrong asset
 * would take that other token from the payer and hand it back in a refund.
 * False as well for an instance that was never initialized.
 */
export async function escrowHoldsAsset(
  asset: PaymentAsset,
  escrow: Pick<EscrowService, "getToken"> = escrowFor(asset),
): Promise<boolean> {
  const expected = resolveStellarAsset(asset).contractId(getNetworkPassphrase());
  const key = `${escrowContractId(asset)}:${expected}`;
  if (confirmedTokens.has(key)) return true;
  let token: string;
  try {
    token = await escrow.getToken();
  } catch (err) {
    if (err instanceof EscrowContractError) return false;
    throw err;
  }
  if (token === expected) confirmedTokens.add(key);
  return token === expected;
}

export function __resetEscrowTokensForTests(): void {
  confirmedTokens.clear();
}
