import { setTimeout as sleep } from 'node:timers/promises';
import type { ChainClock } from './chain/clock.ts';
import { receiverHex } from './chain/reader.ts';
import type { ChainReader } from './chain/reader.ts';
import type { Logger } from './logger.ts';
import type { Store } from './store.ts';

export type MonitorState = 'starting' | 'ready' | 'offline';

export const BILLING_ACCOUNT = 'billing';
export const roundAccount = (roundId: string): string => `round:${roundId}`;

/**
 * An account to read. A viewing key reads every address of its account. With `onlyAddress`,
 * payments to the other ones are left out.
 */
export type Account = { key: string; viewingKey: string; fromHeight: number; onlyAddress?: string };

type Followed = Account & {
  /** Whether the wallet knows the account. */
  watched: boolean;
  /** Whether its payments are as new as the clock. */
  read: boolean;
};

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
  readonly #accounts = new Map<string, Followed>();
  /** Problems that were logged and are not over yet, so a long outage does not fill the log. */
  readonly #reported = new Set<string>();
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

  /** Adds an account. Its payments appear after the next read that reaches the network. */
  follow(account: Account): void {
    if (!this.#accounts.has(account.key)) this.#accounts.set(account.key, { ...account, watched: false, read: false });
  }

  /** Whether the payments of an account are up to date. Before that, missing ones mean nothing. */
  hasRead(key: string): boolean {
    return this.#accounts.get(key)?.read ?? false;
  }

  freshAddress(key: string): Promise<string> {
    return this.#exclusive(() => this.#reader.freshAddress(key));
  }

  /** Reads new blocks now. Calls are queued, because the wallet runs one scan at a time. */
  refresh(): Promise<void> {
    return this.#exclusive(async () => {
      const accounts = [...this.#accounts.values()];
      for (const account of accounts) {
        if (!account.watched) account.watched = await this.#attempt(account, () => this.#reader.watch(account));
      }
      const clock = await this.#reader.refresh();
      for (const account of accounts) {
        if (account.watched) account.read = await this.#attempt(account, () => this.#read(account));
      }
      this.#clock = clock;
      this.#lastRead = new Date();
      if (this.#state !== 'ready') this.#log.info(`Reading Zcash testnet at block ${clock.height}`);
      this.#state = 'ready';
    });
  }

  async #read({ key, onlyAddress }: Account): Promise<void> {
    const only = onlyAddress === undefined ? null : receiverHex(onlyAddress);
    const received = await this.#reader.received(key);
    const payments = only === null ? received : received.filter((payment) => payment.receiver === only);
    this.#store.replacePayments(
      key,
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

  /** One account with a problem must not stop the others. It is tried again at the next read. */
  async #attempt({ key }: Account, work: () => Promise<void>): Promise<boolean> {
    try {
      await work();
      this.#reported.delete(key);
      return true;
    } catch (error) {
      if (!this.#reported.has(key)) this.#log.warn('An account cannot be read yet, it will be tried again', error);
      this.#reported.add(key);
      return false;
    }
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
        this.#reported.delete('chain');
      } catch (error) {
        if (!this.#reported.has('chain')) this.#log.warn('Cannot read Zcash right now, retrying', error);
        this.#reported.add('chain');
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
