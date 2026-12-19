import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Buyer } from '../../src/client/buyer.ts';
import { LIST_PRICES, priceInZatoshis } from '../../src/server/billing.ts';
import { silentLogger } from '../../src/server/logger.ts';
import { ExchangeRates } from '../../src/server/rates.ts';
import { testSecret } from '../support/fixtures.ts';
import { FakeChain, startServer, textFile } from '../support/test-server.ts';
import type { FakePayer, TestServer } from '../support/test-server.ts';

let chain: FakeChain;
let server: TestServer;
let buyer: Buyer;

beforeEach(async () => {
  chain = new FakeChain();
  server = await startServer({ chain });
  buyer = new Buyer(server.api, testSecret(1), 'https://proof.example');
});
afterEach(() => server.stop());

async function createRound(orderId: string | null = null): Promise<string> {
  const id = await buyer.createRound({
    title: 'Translation of the user guide',
    buyerName: 'Openwissel Foundation',
    deadline: chain.time + 3_600,
    files: [await textFile('requirements.txt', 'Translate 40 pages.')],
    method: 'relay',
    orderId,
  });
  await server.tick();
  return id;
}

async function pay(address: string, zatoshis: number): Promise<void> {
  chain.broadcast([{ to: address, amount: BigInt(zatoshis) }]);
  chain.pass(25);
  await server.tick();
}

describe('prices', () => {
  it('converts dollars at the market rate and charges a tenth on testnet', () => {
    expect(priceInZatoshis(LIST_PRICES.round, 680)).toBe(720_600);
    expect(priceInZatoshis(LIST_PRICES.review, 680)).toBe(29_500);
    expect(priceInZatoshis(LIST_PRICES.round, 680, 100)).toBe(7_205_900);
  });

  it('lists both figures', async () => {
    const { prices, usdPerZec } = await server.api.prices();
    expect(usdPerZec).toBe(680);
    expect(prices).toContainEqual({ product: 'round', listCents: 4_900, testnetPercent: 10, zatoshis: 720_600 });
  });
});

describe('paid rounds', () => {
  it('gives the first round away and asks for a payment after that', async () => {
    await createRound();
    await expect(createRound()).rejects.toMatchObject({ status: 402, code: 'payment-required' });

    const order = await server.api.createOrder(buyer.token, 'round');
    expect(order.status).toBe('waiting');
    await expect(createRound(order.id)).rejects.toMatchObject({ code: 'order-not-paid' });

    await pay(order.address, order.zatoshis);
    expect((await server.api.order(buyer.token, order.id)).status).toBe('paid');
    const id = await createRound(order.id);
    expect((await buyer.round(id)).invitationLimit).toBe(10);
    expect((await server.api.order(buyer.token, order.id)).status).toBe('used');
    await expect(createRound(order.id)).rejects.toMatchObject({ code: 'order-not-paid' });
  });

  it('limits the free round to three suppliers', async () => {
    const id = await createRound();
    for (const name of ['One', 'Two', 'Three']) await buyer.invite(id, name);
    await expect(buyer.invite(id, 'Four')).rejects.toMatchObject({ code: 'invitation-limit' });
  });

  it('adds up partial payments and asks for the rest', async () => {
    const order = await server.api.createOrder(buyer.token, 'round');
    await pay(order.address, 700_000);
    const partial = await server.api.order(buyer.token, order.id);
    expect(partial).toMatchObject({ status: 'partial', received: 700_000 });
    expect(partial.uri).toContain('amount=0.000206');
    await pay(order.address, order.zatoshis - 700_000);
    expect((await server.api.order(buyer.token, order.id)).status).toBe('paid');
  });

  it('matches payments by address, so customers never get mixed up', async () => {
    const other = new Buyer(server.api, testSecret(2), 'https://proof.example');
    const mine = await server.api.createOrder(buyer.token, 'round');
    const theirs = await server.api.createOrder(other.token, 'round');
    expect(mine.address).not.toBe(theirs.address);
    await pay(theirs.address, theirs.zatoshis);
    expect((await server.api.order(buyer.token, mine.id)).status).toBe('waiting');
    expect((await server.api.order(other.token, theirs.id)).status).toBe('paid');
    await expect(server.api.order(buyer.token, theirs.id)).rejects.toMatchObject({ status: 404 });
  });

  it('gives the payment back when the record never reaches Zcash', async () => {
    const order = await server.api.createOrder(buyer.token, 'round');
    await pay(order.address, order.zatoshis);
    (server.payer as FakePayer).broken = new Error('connection lost');
    const id = await createRound(order.id);
    expect((await server.api.order(buyer.token, order.id)).status).toBe('used');
    chain.pass(2 * 3_600);
    await server.tick();
    expect((await buyer.round(id)).seal.progress).toBe('failed');
    expect((await server.api.order(buyer.token, order.id)).status).toBe('paid');

    (server.payer as FakePayer).broken = null;
    const next = await createRound(order.id);
    expect((await buyer.round(next)).invitationLimit).toBe(10);
    // The failed round is looked at again and again, but it returns the payment only once.
    await server.tick();
    expect((await server.api.order(buyer.token, order.id)).status).toBe('used');
  });

  it('does not count a free round that did not take place', async () => {
    (server.payer as FakePayer).broken = new Error('connection lost');
    await createRound();
    expect(await server.api.allowance(buyer.token)).toEqual({ freeRounds: 0 });
    chain.pass(2 * 3_600);
    await server.tick();
    (server.payer as FakePayer).broken = null;
    expect(await server.api.allowance(buyer.token)).toEqual({ freeRounds: 1 });
    await createRound();
    expect(await server.api.allowance(buyer.token)).toEqual({ freeRounds: 0 });
  });

  it('charges nothing when billing is switched off', async () => {
    server.stop();
    server = await startServer({ chain, billing: false });
    buyer = new Buyer(server.api, testSecret(1), 'https://proof.example');
    await createRound();
    const id = await createRound();
    expect((await buyer.round(id)).invitationLimit).toBe(10);
  });
});

describe('exchange rate', () => {
  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it('reads Kraken first, then CoinGecko', async () => {
    const urls: string[] = [];
    const fetcher = (async (url: string) => {
      urls.push(new URL(url).host);
      return url.includes('kraken') ? answer({ error: ['down'] }) : answer({ zcash: { usd: 651.5 } });
    }) as typeof fetch;
    const rates = new ExchangeRates({ log: silentLogger, fetch: fetcher });
    expect(await rates.current()).toEqual({ usdPerZec: 651.5, source: 'CoinGecko' });
    await rates.current();
    expect(urls).toEqual(['api.kraken.com', 'api.coingecko.com']);
  });

  it('says so when it has to use a fixed rate', async () => {
    const rates = new ExchangeRates({
      log: silentLogger,
      fetch: (async () => {
        throw new TypeError('offline');
      }) as typeof fetch,
    });
    expect((await rates.current()).source).toContain('fixed rate');
  });
});
