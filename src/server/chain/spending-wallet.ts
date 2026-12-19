import { accountIndex } from '@zcashlabs/zcash.js';
import type {
  AccountId,
  LightClient,
  MemorySigner,
  Network,
  Payment,
  SignerBinding,
  WalletClient,
} from '@zcashlabs/zcash.js';
import type { SeedFile } from '../keystore.ts';
import { birthdayAt, firstAddress, openSpendingWallet } from './wallets.ts';

export type Balance = { spendable: bigint; pending: bigint; total: bigint };
export type Output = { to: string; amount: bigint; memo?: string };

/**
 * A small shielded wallet with its key in memory. The relay uses one to pay for sponsored
 * records, and the command line uses one to act as a customer on testnet.
 */
export class SpendingWallet {
  readonly #network: Network;
  readonly #wallet: WalletClient;
  readonly #accountId: AccountId;
  readonly #signer: MemorySigner;
  readonly #binding: SignerBinding;

  private constructor(
    network: Network,
    wallet: WalletClient,
    accountId: AccountId,
    signer: MemorySigner,
    binding: SignerBinding,
  ) {
    this.#network = network;
    this.#wallet = wallet;
    this.#accountId = accountId;
    this.#signer = signer;
    this.#binding = binding;
  }

  static async open(light: LightClient, seed: SeedFile): Promise<SpendingWallet> {
    const wallet = await openSpendingWallet(light);
    const mnemonic = new TextEncoder().encode(seed.phrase);
    try {
      const { account, signer } = await wallet.accounts.import({
        mnemonic,
        accountIndex: accountIndex(0),
        birthday: await birthdayAt(light, seed.birthday),
      });
      const binding = await wallet.accounts.attachSigner({ accountId: account.id, signer });
      if (binding.state !== 'ready') throw new Error('The wallet signer is not ready');
      return new SpendingWallet(light.network, wallet, account.id, signer, binding);
    } catch (error) {
      await wallet.close();
      throw error;
    } finally {
      mnemonic.fill(0);
    }
  }

  async sync(signal?: AbortSignal): Promise<void> {
    const status = await this.#wallet.sync(signal ? { signal } : {});
    if (!status.targetReached) throw new Error('The wallet did not reach the chain tip');
  }

  /** The wallet's first address. It is derived from the key, so it is the same every time. */
  async address(): Promise<string> {
    const account = await this.#signer.getAccount({
      network: this.#network,
      selector: { kind: 'derived', accountIndex: accountIndex(0) },
    });
    try {
      return await firstAddress(account);
    } finally {
      await account.viewing.dispose();
    }
  }

  async balance(): Promise<Balance> {
    const { amounts } = await this.#wallet.getBalance({ accountId: this.#accountId });
    if (amounts === null) throw new Error('The balance is not available before the first sync');
    const { spendable } = amounts.ironwood;
    return { spendable, pending: amounts.total - spendable, total: amounts.total };
  }

  /** Number of notes that can be spent right now, i.e. payments that can run back to back. */
  async spendableNotes(): Promise<number> {
    const { items } = await this.#wallet.listNotes({
      accountId: this.#accountId,
      pool: 'ironwood',
      spendState: 'unspent',
      locked: false,
      limit: 200,
    });
    return items.filter((note) => note.minedHeight !== null).length;
  }

  /**
   * Builds, proves and broadcasts one shielded transaction. Resolves with its transaction ID
   * once the server has accepted it, which is not yet a confirmation, and throws otherwise.
   */
  async send(outputs: readonly Output[], idempotencyKey: string): Promise<string> {
    const payments = outputs.map((output): Payment => ({
      to: output.to,
      amount: output.amount,
      ...(output.memo === undefined ? {} : { memo: { text: output.memo } }),
    }));
    const [first, ...rest] = payments;
    if (!first) throw new Error('A transaction needs at least one output');
    const pending = await this.#wallet.send({
      accountId: this.#accountId,
      payments: [first, ...rest],
      idempotencyKey,
    });
    const { steps } = await pending.snapshot();
    const step = steps.at(-1);
    // The library also resolves when the server refused the transaction or the connection broke.
    const outcome = step?.attempts.at(-1)?.outcome ?? 'nothing';
    if (!step?.txid || outcome !== 'acknowledged')
      throw new Error(`The network did not take the transaction: ${outcome}`);
    return step.txid;
  }

  async close(): Promise<void> {
    try {
      await this.#binding.dispose();
    } finally {
      try {
        await this.#wallet.close();
      } finally {
        await this.#signer.dispose();
      }
    }
  }
}
