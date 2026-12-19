import { z } from 'zod';
import type { Logger } from './logger.ts';

export type Rate = { usdPerZec: number; source: string };

export interface RateSource {
  current(): Promise<Rate>;
}

const FRESH_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 6_000;

/** Used only when no exchange answers. The interface then says so. */
const FALLBACK: Rate = { usdPerZec: 680, source: 'fixed rate, exchanges not reachable' };

type Exchange = { name: string; url: string; read: (body: unknown) => number };

const positive = z.coerce.number().positive().finite();

const EXCHANGES: readonly Exchange[] = [
  {
    name: 'Kraken',
    url: 'https://api.kraken.com/0/public/Ticker?pair=ZECUSD',
    read: (body) =>
      z
        .object({ result: z.object({ XZECZUSD: z.object({ c: z.tuple([positive]).rest(z.unknown()) }) }) })
        .parse(body).result.XZECZUSD.c[0],
  },
  {
    name: 'CoinGecko',
    url: 'https://api.coingecko.com/api/v3/simple/price?ids=zcash&vs_currencies=usd',
    read: (body) => z.object({ zcash: z.object({ usd: positive }) }).parse(body).zcash.usd,
  },
];

/** The ZEC price, from the first public exchange API that answers. Requests carry no user data. */
export class ExchangeRates implements RateSource {
  readonly #log: Logger;
  readonly #fetch: typeof fetch;
  #last: { rate: Rate; at: number } | null = null;
  #pending: Promise<Rate> | null = null;

  constructor(dependencies: { log: Logger; fetch?: typeof fetch }) {
    this.#log = dependencies.log;
    this.#fetch = dependencies.fetch ?? fetch;
  }

  current(): Promise<Rate> {
    if (this.#last && Date.now() - this.#last.at < FRESH_MS) return Promise.resolve(this.#last.rate);
    this.#pending ??= this.#read().finally(() => {
      this.#pending = null;
    });
    return this.#pending;
  }

  async #read(): Promise<Rate> {
    for (const exchange of EXCHANGES) {
      try {
        const response = await this.#fetch(exchange.url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (!response.ok) continue;
        const rate = { usdPerZec: exchange.read(await response.json()), source: exchange.name };
        this.#last = { rate, at: Date.now() };
        return rate;
      } catch (error) {
        this.#log.warn(`No ZEC price from ${exchange.name}`, error);
      }
    }
    return this.#last?.rate ?? FALLBACK;
  }
}
