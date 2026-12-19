import { accountFromViewingKey, addresses, defineNetwork, diversifierIndex } from '@zcashlabs/zcash.js';
import { Api } from '../../src/client/api.ts';
import type { LocalFile } from '../../src/client/files.ts';
import { readFile } from '../../src/client/files.ts';
import { utf8 } from '../../src/protocol/bytes.ts';
import type { Review } from '../../src/shared/api.ts';
import { createApp } from '../../src/server/app.ts';
import { assistantOff, Reviews } from '../../src/server/assistant.ts';
import type { Assistant } from '../../src/server/assistant.ts';
import { Billing } from '../../src/server/billing.ts';
import { CLOSING_DEPTH, clockOf, MEDIAN_SPAN } from '../../src/server/chain/clock.ts';
import type { ChainClock } from '../../src/server/chain/clock.ts';
import { receiverHex } from '../../src/server/chain/reader.ts';
import type { ChainReader, Received } from '../../src/server/chain/reader.ts';
import type { Balance, Output } from '../../src/server/chain/spending-wallet.ts';
import { addressOfViewingKey, deriveViewingKeys } from '../../src/server/chain/wallets.ts';
import type { AccountLedger, Registry } from '../../src/server/keystore.ts';
import type { Demo } from '../../src/server/demo.ts';
import { silentLogger } from '../../src/server/logger.ts';
import { BILLING_ACCOUNT, Monitor } from '../../src/server/monitor.ts';
import { Relay } from '../../src/server/relay.ts';
import type { Payer } from '../../src/server/relay.ts';
import { Rounds } from '../../src/server/rounds.ts';
import { Store } from '../../src/server/store.ts';

export const network = await defineNetwork('testnet');

/** Viewing keys of the public BIP 39 test phrase. Real derivation, worthless keys. */
const keys = await deriveViewingKeys(network, `${'abandon '.repeat(23)}art`, [0, 1, 2, 3, 4, 5]);

export const registry: Registry = {
  network: 'testnet',
  birthday: 1,
  createdAt: '2026-12-19T00:00:00Z',
  billing: keys[0]!,
  rounds: keys.slice(1).map((ufvk, position) => ({ index: position + 1, ufvk })),
};

/** Any further address of an account. A wallet with the viewing key reads it like the first one. */
export async function otherAddress(viewingKey: string, index = 7): Promise<string> {
  const account = await accountFromViewingKey({
    network,
    format: 'ufvk',
    encoded: viewingKey,
    enabledPools: ['ironwood'],
  });
  const request = { format: 'unified', transparent: 'omit', sapling: 'omit', ironwood: 'require' } as const;
  const { address } = await addresses.derive({ account, index: diversifierIndex(BigInt(index)), request });
  await account.viewing.dispose();
  return address;
}

const START = 1_797_690_000;
const CLOCK_BLOCKS = MEDIAN_SPAN + CLOSING_DEPTH;

type Transaction = { txid: string; outputs: Output[]; height: number | null; index: number; time: number | null };

/**
 * A chain for tests, with time under control. It exists only here. The product reads the real
 * network and has no simulated mode.
 */
export class FakeChain {
  time = START;
  height = 4_762_000;
  readonly transactions: Transaction[] = [];
  /** Times of the newest blocks, as many as the clock needs. */
  #times: number[] = Array.from({ length: CLOCK_BLOCKS }, (_, index) => START - (CLOCK_BLOCKS - 1 - index) * 25);
  #addresses = 0;

  /** Adds one block. Its time is the current time unless another one is given. */
  mine(time = this.time): void {
    this.height += 1;
    this.#times = [...this.#times.slice(1), time];
    let index = 1;
    for (const transaction of this.transactions.filter((candidate) => candidate.height === null)) {
      Object.assign(transaction, { height: this.height, index, time });
      index += 1;
    }
  }

  /** Lets time pass and fills it with blocks every 25 seconds. */
  pass(seconds: number): void {
    const end = this.time + seconds;
    while (this.time + 25 <= end) {
      this.time += 25;
      this.mine();
    }
    this.time = end;
  }

  broadcast(outputs: Output[]): string {
    const txid = (this.transactions.length + 1).toString(16).padStart(64, 'f');
    this.transactions.push({ txid, outputs, height: null, index: 0, time: null });
    return txid;
  }

  /** A reader with its own empty cache, like a server that has just started. */
  reader(): ChainReader {
    const accounts = new Map<string, Set<string>>();
    const clock = (): ChainClock => clockOf(this.height, this.#times);
    return {
      watch: async ({ key, viewingKey }) => {
        const own = [await addressOfViewingKey(network, viewingKey), await otherAddress(viewingKey)];
        // After a restart the wallet recognises every address of the account again.
        const others = key === BILLING_ACCOUNT ? this.#billingReceivers : [];
        accounts.set(key, new Set([...own.map((address) => receiverHex(address)!), ...others]));
      },
      refresh: async () => clock(),
      received: async (key) =>
        this.transactions.flatMap((transaction) =>
          transaction.outputs.flatMap((output, outputIndex): Received[] => {
            const receiver = receiverHex(output.to);
            if (transaction.height === null || !receiver || !accounts.get(key)!.has(receiver)) return [];
            return [
              {
                txid: transaction.txid,
                outputIndex,
                height: transaction.height,
                transactionIndex: transaction.index,
                blockTime: transaction.time,
                amount: output.amount,
                receiver,
                memo: output.memo ?? null,
                disclosure: null,
              },
            ];
          }),
        ),
      freshAddress: async (key) => {
        this.#addresses += 1;
        const address = await otherAddress(registry.billing, 1_000 + this.#addresses);
        const receiver = receiverHex(address)!;
        this.#billingReceivers.add(receiver);
        accounts.get(key)!.add(receiver);
        return address;
      },
      addressOf: (viewingKey) => addressOfViewingKey(network, viewingKey),
      transaction: async () => null,
      close: async () => undefined,
    };
  }

  readonly #billingReceivers = new Set<string>();
}

/** A wallet for tests that can be emptied or broken. */
export class FakePayer implements Payer {
  notes = 5;
  broken: Error | null = null;
  sent = 0;
  readonly #chain: FakeChain;

  constructor(chain: FakeChain) {
    this.#chain = chain;
  }

  sync = async (): Promise<void> => undefined;
  close = async (): Promise<void> => undefined;
  spendableNotes = async (): Promise<number> => this.notes;

  async balance(): Promise<Balance> {
    const total = BigInt(this.notes) * 800_000n;
    return { spendable: total, pending: 0n, total };
  }

  async send(outputs: readonly Output[]): Promise<string> {
    if (this.broken) throw this.broken;
    this.sent += 1;
    return this.#chain.broadcast([...outputs]);
  }
}

export type Exchange = { method: string; path: string; request: Uint8Array; response: Uint8Array; headers: string };

export function memoryLedger(): AccountLedger {
  const used = new Set<number>();
  return { isUsed: (index) => used.has(index), markUsed: (index) => void used.add(index) };
}

export async function startServer(options: {
  chain: FakeChain;
  database?: string;
  payer?: Payer | null;
  billing?: boolean;
  assistant?: Assistant;
  dailyRecords?: number;
  dailyReviews?: number;
  webRoot?: string;
  samplesRoot?: string;
  ledger?: AccountLedger;
  clientAddressHeader?: string;
  demo?: Demo | null;
}) {
  const { chain } = options;
  const store = new Store(options.database ?? ':memory:');
  const reader = chain.reader();
  const log = silentLogger;
  const monitor = new Monitor({ reader, store, log });
  const rates = { current: async () => ({ usdPerZec: 680, source: 'test' }) };
  const billing = new Billing({ enabled: options.billing ?? true, store, monitor, rates, log });
  const payer = options.payer === undefined ? new FakePayer(chain) : options.payer;
  const now = () => chain.time;
  const relay = new Relay({ payer, dailyRecords: options.dailyRecords ?? 1_000, store, monitor, log, now });
  const ledger = options.ledger ?? memoryLedger();
  const rounds = new Rounds({ store, monitor, relay, reader, registry, ledger, billing, now });
  const assistant = options.assistant ?? assistantOff;
  const reviews = new Reviews({ store, assistant, log, perDay: options.dailyReviews ?? Infinity });
  monitor.follow({ key: BILLING_ACCOUNT, viewingKey: registry.billing, fromHeight: 1 });
  rounds.resume();

  /** One turn of the server's loop: read the chain, then everything that follows from it. */
  const tick = async (): Promise<void> => {
    await monitor.refresh();
    billing.onRead();
    rounds.onRead();
    await relay.work();
  };
  await tick();

  const app = createApp({
    store,
    monitor,
    relay,
    rounds,
    billing,
    reviews,
    assistant,
    reader,
    demo: options.demo ?? null,
    log,
    webRoot: options.webRoot ?? null,
    samplesRoot: options.samplesRoot ?? null,
    clientAddressHeader: options.clientAddressHeader ?? null,
  });
  const traffic: Exchange[] = [];
  const api = new Api('', async (input, init) => {
    const response = await app.request(input as string, init);
    const body = init?.body;
    traffic.push({
      method: init?.method ?? 'GET',
      path: String(input),
      request: typeof body === 'string' ? utf8(body) : body instanceof Uint8Array ? body : new Uint8Array(),
      response: new Uint8Array(await response.clone().arrayBuffer()),
      headers: JSON.stringify(init?.headers ?? {}),
    });
    return response;
  });

  return { api, app, store, relay, monitor, payer, traffic, tick, stop: () => store.close() };
}

export type TestServer = Awaited<ReturnType<typeof startServer>>;

export const textFile = (name: string, text: string): Promise<LocalFile> =>
  readFile({ name, arrayBuffer: async () => new Uint8Array(utf8(text)).buffer });

export const sampleReview: Review = {
  summary: 'Nearly ready.',
  findings: [
    {
      severity: 'high',
      kind: 'ambiguity',
      title: 'Support period has no start date',
      detail: 'One supplier may count from delivery, another from acceptance.',
      quote: '30 days of support',
      suggestion: '30 calendar days of support, starting on the day of written acceptance.',
    },
  ],
  checklist: [
    { criterion: 'Price', weight: 40, evidence: 'Fixed total price' },
    { criterion: 'Experience', weight: 60, evidence: 'Two similar projects' },
  ],
  questions: ['Who signs the acceptance?'],
};
