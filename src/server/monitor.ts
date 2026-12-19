import { setTimeout as sleep } from 'node:timers/promises';
import type { ChainClock } from './chain/clock.ts';
import type { ChainReader } from './chain/reader.ts';
import type { Logger } from './logger.ts';
import type { Store } from './store.ts';

export type MonitorState = 'starting' | 'ready' | 'offline';

export const BILLING_ACCOUNT = 'billing';
export const roundAccount = (roundId: string): string => `round:${roundId}`;

const POLL_MS = 8_000;
const RETRY_MS = 5_000;

/**
 * Keeps the chain cache up to date. It rebuilds the cache from Zcash at every start, so deleting
 * the database rows or restarting the process cannot change the result of a verification.
 */
export class Monitor {
  readonly #reader: ChainReader;
  readonly #store: Store;
  readonly #log: Logger;
  readonly #accounts = new Set<string>();
  readonly #listeners: (() => void | Promise<void>)[] = [];
  #clock: ChainClock | null = null;
  #state: MonitorState = 'starting';
  #lastRead: Date | null = null;
  #running = false;
  #loop: Promise<void> = Promise.resolve();
  #turn: Promise<unknown> = Promise.resolve();
  #wake = new AbortController();

  constructor(dependencies: { reader: ChainReader; store: Store; log: Logger }) {
    this.#reader = dependencies.reader;
    this.#store = dependencies.store;
    this.#log = dependencies.log;
  }

  get clock(): ChainClock | null {
    return this.#clock;
  }

  get state(): MonitorState {
    return this.#state;
  }

  get lastRead(): Date | null {
    return this.#lastRead;
  }

  /** Runs after every successful read of the chain. */
  onRead(listener: () => void | Promise<void>): void {
    this.#listeners.push(listener);
  }

  /** Adds an account. Its payments appear after the next read. */
  async watch(account: { key: string; viewingKey: string; fromHeight: number }): Promise<void> {
    await this.#exclusive(() => this.#reader.watch(account));
    this.#accounts.add(account.key);
  }

  isWatching(key: string): boolean {
    return this.#accounts.has(key);
  }

  freshAddress(key: string): Promise<string> {
    return this.#exclusive(() => this.#reader.freshAddress(key));
  }

  /** Reads new blocks now. Calls are queued, because the wallet runs one scan at a time. */
  refresh(): Promise<void> {
    return this.#exclusive(async () => {
      const clock = await this.#reader.refresh();
      for (const account of this.#accounts) {
        const payments = await this.#reader.received(account);
        this.#store.replacePayments(
          account,
          payments.map((payment) => ({
            txid: payment.txid,
            output_index: payment.outputIndex,
            height: payment.height,
            transaction_index: payment.transactionIndex,
            block_time: payment.blockTime,
            amount: Number(payment.amount),
            receiver: payment.receiver,
            memo: payment.memo,
            disclosure: payment.disclosure ? JSON.stringify(payment.disclosure) : null,
          })),
        );
      }
      this.#clock = clock;
      this.#lastRead = new Date();
      if (this.#state !== 'ready') this.#log.info(`Reading Zcash testnet at block ${clock.height}`);
      this.#state = 'ready';
    });
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    this.#loop = this.#run();
  }

  /** Ends the current pause, so something that was just sent shows up sooner. */
  nudge(): void {
    this.#wake.abort();
  }

  async stop(): Promise<void> {
    this.#running = false;
    this.nudge();
    await this.#loop;
    await this.#turn.catch(() => undefined);
  }

  async #run(): Promise<void> {
    while (this.#running) {
      let pause = POLL_MS;
      try {
        await this.refresh();
        for (const listener of this.#listeners) await listener();
      } catch (error) {
        if (this.#state !== 'offline') this.#log.warn('Cannot read Zcash right now, retrying', error);
        this.#state = this.#clock ? 'offline' : 'starting';
        pause = RETRY_MS;
      }
      this.#wake = new AbortController();
      await sleep(pause, undefined, { signal: this.#wake.signal }).catch(() => undefined);
    }
  }

  #exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#turn.then(work, work);
    this.#turn = next.catch(() => undefined);
    return next;
  }
}
