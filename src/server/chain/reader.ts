import type { AccountId, LightClient, TransactionOutput, WalletClient } from '@zcashlabs/zcash.js';
import { bytesToHex } from '../../disclosure/bytes.ts';
import { findReceivedOutputs, memoText, orchardReceiver } from '../../disclosure/index.ts';
import type { OutputDisclosure } from '../../disclosure/index.ts';
import type { PublicTransaction } from '../../protocol/verify.ts';
import { addressOfViewingKey, birthdayAt, openWatchOnlyWallet, SHIELDED_ADDRESS } from './wallets.ts';
import { readBlockTime, readClock, readPoint } from './clock.ts';
import type { ChainClock } from './clock.ts';

/** One payment that arrived at a watched account, as its viewing key sees it. */
export type Received = {
  txid: string;
  outputIndex: number;
  height: number | null;
  transactionIndex: number | null;
  blockTime: number | null;
  amount: bigint;
  /** Raw receiver of the address that was paid, in hex. Tells apart addresses of one account. */
  receiver: string | null;
  memo: string | null;
  /** Opens this one output for anyone, without the viewing key. */
  disclosure: OutputDisclosure | null;
};

/** What the rest of the server needs from Zcash. Tests replace it; the product has one version. */
export interface ChainReader {
  /** Starts watching an account. `fromHeight` is the first block that can hold a payment to it. */
  watch(account: { key: string; viewingKey: string; fromHeight: number }): Promise<void>;
  /** Reads the newest blocks and returns the clock at the new tip. */
  refresh(): Promise<ChainClock>;
  received(key: string): Promise<Received[]>;
  /** A new address of the account that nobody can link to its other addresses. */
  freshAddress(key: string): Promise<string>;
  addressOf(viewingKey: string): Promise<string>;
  /** A public transaction by ID, with its place on the chain. Needs no key. */
  transaction(txid: string): Promise<PublicTransaction | null>;
  close(): Promise<void>;
}

export async function readTransaction(light: LightClient, txid: string): Promise<PublicTransaction | null> {
  const transaction = await light.getTransaction({ txid: txid as never });
  if (!transaction) return null;
  const height = transaction.observation.inclusion?.height ?? null;
  return { raw: transaction.raw, height, blockTime: height === null ? null : await readBlockTime(light, height) };
}

type Watched = { accountId: AccountId; viewingKey: string };

/** Reads the chain with viewing keys only. This class has no way to create a transaction. */
export class ZcashReader implements ChainReader {
  readonly #light: LightClient;
  readonly #wallet: WalletClient;
  readonly #accounts = new Map<string, Watched>();
  /** Outputs of a mined transaction never change, so they are decrypted once. */
  readonly #outputs = new Map<string, Omit<Received, 'height' | 'transactionIndex' | 'blockTime'>[]>();

  private constructor(light: LightClient, wallet: WalletClient) {
    this.#light = light;
    this.#wallet = wallet;
  }

  static async open(light: LightClient): Promise<ZcashReader> {
    return new ZcashReader(light, await openWatchOnlyWallet(light));
  }

  async watch(account: { key: string; viewingKey: string; fromHeight: number }): Promise<void> {
    if (this.#accounts.has(account.key)) return;
    const { id } = await this.#wallet.accounts.import({
      viewingKey: account.viewingKey,
      birthday: await birthdayAt(this.#light, account.fromHeight),
      viewOnly: true,
      name: account.key,
      // Records are shielded. Leaving other pools out also avoids asking the server about the
      // transparent addresses of the key.
      enabledPools: ['ironwood'],
    });
    this.#accounts.set(account.key, { accountId: id, viewingKey: account.viewingKey });
  }

  async refresh(): Promise<ChainClock> {
    if (this.#accounts.size > 0) await this.scan();
    return readClock(this.#light);
  }

  /** Scans to the chain tip, or only to `lastBlock` when nothing after it matters. */
  async scan(lastBlock?: number): Promise<void> {
    const target = lastBlock === undefined ? undefined : await readPoint(this.#light, lastBlock);
    const status = await this.#wallet.sync(target ? { target } : {});
    if (!status.targetReached) throw new Error('The scan did not reach its last block');
  }

  async received(key: string): Promise<Received[]> {
    const account = this.#require(key);
    const payments: Received[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.#wallet.getHistory({
        accountId: account.accountId,
        limit: 200,
        ...(cursor ? { cursor } : {}),
      });
      for (const entry of page.items) {
        const { minedHeight: height, transactionIndex, blockTime } = entry;
        for (const output of await this.#outputsOf(key, account, entry.txid)) {
          payments.push({ ...output, height, transactionIndex, blockTime });
        }
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return payments;
  }

  async #outputsOf(key: string, account: Watched, txid: string) {
    const cacheKey = `${key}/${txid}`;
    const cached = this.#outputs.get(cacheKey);
    if (cached) return cached;
    const transaction = await this.#wallet.getTransaction({ txid: txid as never });
    const mine = (transaction?.outputs ?? []).filter(
      (output) => output.receivingAccountIds.includes(account.accountId) && output.isChange !== true,
    );
    const raw = transaction?.raw ?? null;
    const disclosed = raw ? disclosuresOf(raw, account.viewingKey) : [];
    const outputs = mine.map((output) => {
      const memo = textOf(output);
      const match = disclosed.find((other) => other.value === output.value && memoText(other.memo) === (memo ?? ''));
      return {
        txid,
        outputIndex: output.outputIndex,
        amount: output.value ?? 0n,
        receiver: match ? bytesToHex(match.recipient) : receiverHex(output.address),
        memo,
        disclosure: match?.disclosure ?? null,
      };
    });
    // Without the full transaction the memo is still unknown, so ask again next time.
    if (raw) this.#outputs.set(cacheKey, outputs);
    return outputs;
  }

  async freshAddress(key: string): Promise<string> {
    const { accountId } = this.#require(key);
    const { address } = await this.#wallet.addresses.next({ accountId, request: SHIELDED_ADDRESS });
    return address;
  }

  addressOf(viewingKey: string): Promise<string> {
    return addressOfViewingKey(this.#light.network, viewingKey);
  }

  transaction(txid: string): Promise<PublicTransaction | null> {
    return readTransaction(this.#light, txid);
  }

  async close(): Promise<void> {
    await this.#wallet.close();
  }

  #require(key: string): Watched {
    const account = this.#accounts.get(key);
    if (!account) throw new Error(`Account ${key} is not watched`);
    return account;
  }
}

/**
 * Delivery proofs for what the account received. Anybody can pay to the address of a round with a
 * kind of transaction that is newer than this code. Such a record counts, but it has no proof.
 */
function disclosuresOf(raw: Uint8Array, viewingKey: string) {
  try {
    return findReceivedOutputs(raw, viewingKey);
  } catch {
    return [];
  }
}

/** Two encodings of an address can differ while they pay the same receiver. */
export function receiverHex(address: string | null): string | null {
  try {
    return address ? bytesToHex(orchardReceiver(address)) : null;
  } catch {
    return null;
  }
}

function textOf(output: TransactionOutput): string | null {
  return output.memo.kind === 'text' ? output.memo.text : null;
}
