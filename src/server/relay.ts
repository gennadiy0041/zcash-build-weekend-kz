import { createHash } from 'node:crypto';
import type { Balance, Output } from './chain/spending-wallet.ts';
import type { Logger } from './logger.ts';
import type { Monitor } from './monitor.ts';
import { DAY_MS } from './rate-limit.ts';
import type { SealRow, Store } from './store.ts';

/** The part of a spending wallet that the relay uses. */
export interface Payer {
  sync(): Promise<void>;
  balance(): Promise<Balance>;
  spendableNotes(): Promise<number>;
  send(outputs: readonly Output[], idempotencyKey: string): Promise<string>;
  close(): Promise<void>;
}

/**
 * Paid to the round address with every record. It stays in the buyer's round account. Wallets
 * hide or refuse smaller amounts, and an equal amount for everyone reveals nothing.
 */
export const RECORD_ZATOSHIS = 10_000n;

/** Upper bound of the network fee for one record (ZIP 317). */
const FEE_ZATOSHIS = 10_000n;
const NEEDED = RECORD_ZATOSHIS + FEE_ZATOSHIS;

const MAX_ATTEMPTS = 4;
/** A transaction expires after 120 blocks, about 50 minutes. After that it can be sent again. */
const EXPIRY_MS = 60 * 60 * 1000;

export type RelayStatus = {
  state: 'off' | 'starting' | 'ready' | 'refilling' | 'empty';
  zatoshis: number;
  /** How many records can be sent right now without waiting for change. */
  readyNotes: number;
};

/**
 * Sends sponsored records one by one. The memo is already signed by the buyer or the supplier,
 * so the relay can pay for a record but can neither write nor change one.
 */
export class Relay {
  readonly #store: Store;
  readonly #monitor: Monitor;
  readonly #log: Logger;
  readonly #payer: Payer | null;
  readonly #dailyRecords: number;
  #status: RelayStatus;
  #working: Promise<void> | null = null;
  #again = false;

  constructor(dependencies: { payer: Payer | null; dailyRecords: number; store: Store; monitor: Monitor; log: Logger }) {
    this.#payer = dependencies.payer;
    this.#dailyRecords = dependencies.dailyRecords;
    this.#store = dependencies.store;
    this.#monitor = dependencies.monitor;
    this.#log = dependencies.log;
    this.#status = { state: this.#payer ? 'starting' : 'off', zatoshis: 0, readyNotes: 0 };
  }

  get status(): RelayStatus {
    // A public server must not let visitors empty the paying wallet in one afternoon.
    const usedUp = this.#store.countRelaySeals(Date.now() - DAY_MS) >= this.#dailyRecords;
    return usedUp ? { ...this.#status, state: 'empty' } : this.#status;
  }

  /** True when a new sponsored record can be accepted. */
  get available(): boolean {
    return ['ready', 'refilling'].includes(this.status.state);
  }

  /** Works through the queue. Safe to call at any time and as often as needed. */
  work(): Promise<void> {
    this.#again = true;
    this.#working ??= this.#drain().finally(() => {
      this.#working = null;
    });
    return this.#working;
  }

  async stop(): Promise<void> {
    await this.#working;
    await this.#payer?.close();
  }

  async #drain(): Promise<void> {
    if (!this.#payer) return;
    while (this.#again) {
      this.#again = false;
      this.#reconcile();
      try {
        await this.#payer.sync();
        await this.#measure(this.#payer);
        for (const seal of this.#store.sealsIn('queued')) {
          if (this.#status.zatoshis < Number(NEEDED) || this.#status.readyNotes === 0) break;
          await this.#send(this.#payer, seal);
          await this.#payer.sync();
          await this.#measure(this.#payer);
        }
      } catch (error) {
        this.#log.warn('The relay could not reach the network, it will try again', error);
      }
    }
  }

  async #measure(payer: Payer): Promise<void> {
    const balance = await payer.balance();
    const notes = balance.spendable >= NEEDED ? await payer.spendableNotes() : 0;
    const state = notes > 0 ? 'ready' : balance.total >= NEEDED ? 'refilling' : 'empty';
    this.#status = { state, zatoshis: Number(balance.total), readyNotes: notes };
  }

  /** Compares the queue with the chain, so a restart never sends a record twice without need. */
  #reconcile(): void {
    if (this.#monitor.state !== 'ready') return;
    for (const seal of this.#store.sealsIn('queued', 'sending', 'sent', 'waiting')) {
      const onChain = this.#store.payments(`round:${seal.round_id}`).find((payment) => payment.memo === seal.memo);
      if (onChain) {
        if (seal.txid !== onChain.txid || seal.state !== 'sent') {
          this.#store.updateSeal(seal.memo, { state: 'sent', txid: onChain.txid });
        }
      } else if (seal.state === 'sending' || (seal.state === 'sent' && Date.now() - seal.updated_at > EXPIRY_MS)) {
        // Interrupted or expired. A duplicate would be harmless: a repeated memo counts once.
        this.#store.updateSeal(seal.memo, { state: 'queued' });
      }
    }
  }

  async #send(payer: Payer, seal: SealRow): Promise<void> {
    const round = this.#store.round(seal.round_id);
    if (!round) return;
    this.#store.updateSeal(seal.memo, { state: 'sending', attempt: true });
    try {
      const txid = await payer.send(
        [{ to: round.record_address, amount: RECORD_ZATOSHIS, memo: seal.memo }],
        createHash('sha256').update(`${seal.memo}/${seal.attempts}`).digest('hex'),
      );
      this.#store.updateSeal(seal.memo, { state: 'sent', txid });
      this.#log.info('Record sent');
      this.#monitor.nudge();
    } catch (error) {
      const final = seal.attempts + 1 >= MAX_ATTEMPTS;
      this.#log.warn(final ? 'Record not sent' : 'Record not sent, it will be tried again', error);
      this.#store.updateSeal(seal.memo, {
        state: final ? 'failed' : 'queued',
        problem: final ? 'The network did not accept the transaction.' : null,
      });
      throw error;
    }
  }
}
