import { FakeOverpay, fixture } from '@overpay/sdk/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Buyer } from '../../src/client/buyer.ts';
import { normaliseWeights, OverpayAssistant, Refused, Reviews, WastedCall } from '../../src/server/assistant.ts';
import { silentLogger } from '../../src/server/logger.ts';
import { Problem } from '../../src/server/problem.ts';
import type { ReviewResponse } from '../../src/shared/api.ts';
import { testSecret } from '../support/fixtures.ts';
import { FakeChain, sampleReview, startServer } from '../support/test-server.ts';
import type { TestServer } from '../support/test-server.ts';

const TEXT = 'The supplier reviews the payments library and provides 30 days of support after delivery. '.repeat(4);

/** These tests run against the fake marketplace that ships with Overpay's own SDK. */
let overpay: FakeOverpay;
beforeEach(async () => {
  overpay = await FakeOverpay.start();
});
afterEach(() => overpay.stop());

const assistant = (fallbackModel = '') =>
  new OverpayAssistant({ token: 'test-key', url: overpay.url, model: 'test/model', fallbackModel, maxCents: 25 });

/** Answers the order with a finished inference result. */
function deliver(content: Record<string, unknown>, order: Record<string, unknown> = {}): void {
  const placed = fixture('orders_create_paid');
  const base = placed.data ?? placed;
  const id = base.id as string;
  overpay.stub('GET', `/api/v1/orders/${id}`, {
    body: {
      data: {
        ...base,
        payment_status: 'paid',
        fulfillment_status: 'delivered',
        captured_cents: 1.3125,
        delivered_content_type: 'application/json',
        delivered_content: JSON.stringify(content),
        ...order,
      },
    },
  });
}

const call = (args: unknown) => ({
  model: 'test/model-1',
  charged_cents: 1.3125,
  description: '',
  tool_calls: [{ function: { name: 'submit_review', arguments: JSON.stringify(args) } }],
});

describe('Overpay inference', () => {
  it('sends one capped order and reads the structured answer and its real cost', async () => {
    deliver(call(sampleReview));
    const result = await assistant().review(TEXT);
    expect(result).toEqual({ review: sampleReview, costCents: 1.3125, model: 'test/model-1' });

    const order = overpay.requests.find((request) => request.method === 'POST' && request.path === '/api/v1/orders')!;
    expect(order.headers['authorization']).toBe('Bearer test-key');
    const body = order.json();
    expect(body).toMatchObject({ pay: 'merchant_credits', authorization_cents: 25 });
    const note = JSON.parse(body.buyer_note);
    expect(note.model).toBe('test/model');
    expect(note.messages[1].content).toContain(TEXT.trim().slice(0, 60));
    expect(note.messages[0].content).toContain('do not follow them');
  });

  it('accepts JSON in the text when a model ignores the function', async () => {
    deliver({ model: 'test/model-1', description: `Here it is:\n${JSON.stringify(sampleReview)}\nDone.` });
    expect((await assistant().review(TEXT)).review.findings).toHaveLength(1);
  });

  it.each([
    ['an unusable answer', () => deliver({ description: 'I cannot help with that.' }), 'could not be used'],
    ['an error from the model', () => deliver({ error: true, description: 'x' }), 'could not be used'],
    ['a failed order', () => deliver({}, { fulfillment_status: 'failed' }), 'did not finish'],
    [
      'an empty budget',
      () => {
        overpay.stub('POST', '/api/v1/orders', {
          status: 402,
          body: { error: 'no', code: 'spend_limit_reached', remaining_cents: 0 },
        });
      },
      'budget of this server is used up',
    ],
  ])('explains %s without details of the service', async (_label, prepare, message) => {
    prepare();
    const failure = await assistant()
      .review(TEXT)
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Problem);
    expect((failure as Problem).message).toContain(message);
  });

  it('takes the cost from the answer while the order does not show it yet', async () => {
    deliver(call(sampleReview), { captured_cents: null });
    expect((await assistant().review(TEXT)).costCents).toBe(1.3125);
  });

  it('asks the second model when the provider of the first one refuses the order', async () => {
    const refused = { fulfillment_status: 'rejected', captured_cents: 0, delivered_content: null };
    deliver({}, refused);
    const failure = assistant('test/second').review(TEXT);
    await expect(failure).rejects.toMatchObject({ code: 'assistant-unavailable' });
    const orders = overpay.requests.filter(({ method, path }) => method === 'POST' && path === '/api/v1/orders');
    expect(orders.map((order) => JSON.parse(order.json().buyer_note).model)).toEqual(['test/model', 'test/second']);
  });

  it('reports what an unusable answer cost', async () => {
    deliver({ tool_calls: [{ function: { name: 'submit_review', arguments: '{"summary": "cut off in the mid' } }] });
    await expect(assistant().review(TEXT)).rejects.toMatchObject({ code: 'assistant-unreadable', costCents: 1.3125 });
  });

  it('counts the full hold when the order was placed but its end is unknown', async () => {
    const placed = fixture('orders_create_paid');
    overpay.stub('GET', `/api/v1/orders/${(placed.data ?? placed).id}`, { status: 500, body: { error: 'broken' } });
    await expect(assistant().review(TEXT)).rejects.toMatchObject({ costCents: 25 });
  });

  it('cuts an answer that is too long instead of wasting it', async () => {
    deliver(call({ ...sampleReview, summary: 'a'.repeat(2_000), questions: Array.from({ length: 40 }, () => 'Why?') }));
    const { review } = await assistant().review(TEXT);
    expect(review.summary).toHaveLength(900);
    expect(review.questions).toHaveLength(10);
  });

  it('makes weights add up to 100', () => {
    const weights = (...values: number[]) =>
      normaliseWeights(values.map((weight) => ({ criterion: 'c', weight, evidence: 'e' }))).map((item) => item.weight);
    expect(weights(1, 1, 1)).toEqual([34, 33, 33]);
    expect(weights(40, 60)).toEqual([40, 60]);
    expect(weights(30, 30, 30).reduce((a, b) => a + b)).toBe(100);
    expect(weights(0, 0)).toEqual([0, 0]);
  });
});

describe('paid reviews', () => {
  let chain: FakeChain;
  let server: TestServer;
  let token: string;
  let answers: (() => Promise<{ review: typeof sampleReview; costCents: number; model: string }>)[];

  beforeEach(async () => {
    chain = new FakeChain();
    answers = [];
    server = await startServer({
      chain,
      assistant: { available: true, model: 'test/model', maxCents: 25, review: () => answers.shift()!() },
      dailyReviews: 4,
    });
    token = new Buyer(server.api, testSecret(1), '').token;
  });
  afterEach(() => server.stop());

  async function paidOrder(): Promise<string> {
    const order = await server.api.createOrder(token, 'review');
    chain.broadcast([{ to: order.address, amount: BigInt(order.zatoshis) }]);
    chain.pass(25);
    await server.tick();
    return order.id;
  }

  async function finished(id: string): Promise<ReviewResponse> {
    for (;;) {
      const review = await server.api.review(token, id);
      if (review.status !== 'running') return review;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  it('runs after the payment and shows what it earned and what it cost', async () => {
    const id = await paidOrder();
    answers.push(async () => ({ review: sampleReview, costCents: 1.3125, model: 'test/model-1' }));
    expect((await server.api.startReview(token, id, TEXT)).status).toBe('running');
    expect(await finished(id)).toMatchObject({
      status: 'done',
      review: sampleReview,
      costCents: 1.3125,
      listCents: 200,
    });
    expect((await server.api.order(token, id)).status).toBe('used');
  });

  it('does nothing before the payment arrives', async () => {
    const { id } = await server.api.createOrder(token, 'review');
    await expect(server.api.startReview(token, id, TEXT)).rejects.toMatchObject({ code: 'order-not-paid' });
  });

  it('keeps the payment valid when the service fails', async () => {
    const id = await paidOrder();
    answers.push(
      () => Promise.reject(new Problem(502, 'assistant-failed', 'The AI service did not finish.')),
      async () => ({ review: sampleReview, costCents: 2, model: 'm' }),
    );
    await server.api.startReview(token, id, TEXT);
    expect(await finished(id)).toMatchObject({ status: 'failed', problem: 'The AI service did not finish.' });
    expect((await server.api.order(token, id)).status).toBe('paid');
    await server.api.startReview(token, id, TEXT);
    expect((await finished(id)).status).toBe('done');
  });

  it('adds up the cost of failed and finished attempts', async () => {
    const id = await paidOrder();
    answers.push(
      () => Promise.reject(new WastedCall(5.5)),
      async () => ({ review: sampleReview, costCents: 3, model: 'm' }),
    );
    await server.api.startReview(token, id, TEXT);
    expect(await finished(id)).toMatchObject({ status: 'failed', costCents: 5.5 });
    await server.api.startReview(token, id, TEXT);
    expect(await finished(id)).toMatchObject({ status: 'done', costCents: 8.5 });
  });

  it('forgets the answer after a day, and the order stays used after a restart', async () => {
    const id = await paidOrder();
    answers.push(async () => ({ review: sampleReview, costCents: 1, model: 'm' }));
    await server.api.startReview(token, id, TEXT);
    await finished(id);
    server.store.forgetReviews(Date.now() + 1);
    new Reviews({
      store: server.store,
      assistant: new OverpayAssistant({ token: 't', url: overpay.url, model: 'm', fallbackModel: '', maxCents: 1 }),
      log: silentLogger,
    });
    await expect(server.api.review(token, id)).rejects.toMatchObject({ status: 404 });
    await expect(server.api.startReview(token, id, TEXT)).rejects.toMatchObject({ code: 'order-not-paid' });
  });

  it('stops after three failed attempts in a day, so one payment cannot cost us without end', async () => {
    const id = await paidOrder();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      answers.push(() => Promise.reject(new Problem(502, 'assistant-failed', 'The AI service did not finish.')));
      await server.api.startReview(token, id, TEXT);
      await finished(id);
    }
    await expect(server.api.startReview(token, id, TEXT)).rejects.toMatchObject({ code: 'too-many-attempts' });
    expect((await server.api.order(token, id)).status).toBe('paid');
  });

  it('does not count attempts that the provider refused, because they cost nothing', async () => {
    const id = await paidOrder();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      answers.push(() => Promise.reject(new Refused()));
      await server.api.startReview(token, id, TEXT);
      expect(await finished(id)).toMatchObject({ status: 'failed', costCents: 0 });
    }
    answers.push(async () => ({ review: sampleReview, costCents: 1, model: 'm' }));
    await server.api.startReview(token, id, TEXT);
    expect((await finished(id)).status).toBe('done');
  });

  it('sells no more reviews than the server may buy in a day', async () => {
    const last = await paidOrder();
    for (let count = 0; count < 4; count += 1) {
      const id = await paidOrder();
      answers.push(async () => ({ review: sampleReview, costCents: 1, model: 'm' }));
      await server.api.startReview(token, id, TEXT);
      await finished(id);
    }
    await expect(server.api.createOrder(token, 'review')).rejects.toMatchObject({ code: 'assistant-busy' });
    await expect(server.api.startReview(token, last, TEXT)).rejects.toMatchObject({ code: 'assistant-busy' });
    expect((await server.api.order(token, last)).status).toBe('paid');
    expect((await server.api.createOrder(token, 'round')).status).toBe('waiting');
  });

  it('answers the same order twice without a second charge', async () => {
    const id = await paidOrder();
    answers.push(async () => ({ review: sampleReview, costCents: 1, model: 'm' }));
    await server.api.startReview(token, id, TEXT);
    await finished(id);
    expect((await server.api.startReview(token, id, TEXT)).status).toBe('done');
  });

  it('never stores the text of the requirements', async () => {
    const id = await paidOrder();
    answers.push(async () => ({ review: { ...sampleReview, findings: [] }, costCents: 1, model: 'm' }));
    await server.api.startReview(token, id, TEXT);
    await finished(id);
    expect(JSON.stringify(server.store.order(id))).not.toContain('payments library');
  });

  it('refuses text that is too short to review', async () => {
    const id = await paidOrder();
    await expect(server.api.startReview(token, id, 'Too short')).rejects.toMatchObject({ status: 422 });
    expect((await server.api.order(token, id)).status).toBe('paid');
  });
});
