import { randomBytes } from 'node:crypto';
import { paymentUri, ZATOSHIS } from '../protocol/zip321.ts';
import type { OrderView, PriceList, Product } from '../shared/api.ts';
import { receiverHex } from './chain/reader.ts';
import type { Logger } from './logger.ts';
import { BILLING_ACCOUNT } from './monitor.ts';
import type { Monitor } from './monitor.ts';
import { notFound, Problem } from './problem.ts';
import type { RateSource } from './rates.ts';
import type { OrderRow, Store } from './store.ts';

/** List prices in US cents. docs/BUSINESS.md has the evidence behind them. */
export const LIST_PRICES: { readonly [P in Product]: number } = { round: 49_00, review: 2_00 };

export const FREE_ROUNDS = 1;

/**
 * A faucet gives about 0.125 TAZ a day. At the full price one round would use more than half of
 * that, so testnet charges a tenth. Every price on screen names both figures.
 */
export const TESTNET_PERCENT = 10;

const PRODUCT_NAMES: { readonly [P in Product]: string } = {
  round: 'Qalyp Proof procurement round',
  review: 'Qalyp Proof requirements review',
};

/** Rounds up to 100 zatoshis, so the amount is short enough to compare by eye. */
export function priceInZatoshis(listCents: number, usdPerZec: number, percent = TESTNET_PERCENT): number {
  const coins = ((listCents / 100) * (percent / 100)) / usdPerZec;
  return Math.ceil((coins * Number(ZATOSHIS)) / 100) * 100;
}

/**
 * Shielded payments. Every order gets its own address from the billing viewing key, so a payment
 * is matched by address, and nobody outside can link two customers. The spending key of that
 * account is not on the server.
 */
export class Billing {
  readonly enabled: boolean;
  readonly #store: Store;
  readonly #monitor: Monitor;
  readonly #rates: RateSource;
  readonly #log: Logger;

  constructor(dependencies: { enabled: boolean; store: Store; monitor: Monitor; rates: RateSource; log: Logger }) {
    this.enabled = dependencies.enabled;
    this.#store = dependencies.store;
    this.#monitor = dependencies.monitor;
    this.#rates = dependencies.rates;
    this.#log = dependencies.log;
  }

  async prices(): Promise<PriceList> {
    const { usdPerZec, source } = await this.#rates.current();
    return {
      usdPerZec,
      rateSource: source,
      prices: (Object.keys(LIST_PRICES) as Product[]).map((product) => ({
        product,
        listCents: LIST_PRICES[product],
        testnetPercent: TESTNET_PERCENT,
        zatoshis: priceInZatoshis(LIST_PRICES[product], usdPerZec),
      })),
    };
  }

  async createOrder(workspaceId: string, product: Product): Promise<OrderView> {
    const id = randomBytes(12).toString('base64url');
    this.#store.ensureWorkspace(workspaceId);
    if (!this.enabled) {
      // A self-hosted server without billing: the order exists for the cost overview only.
      const free = { id, workspaceId, product, listCents: 0, zatoshis: 0, usdPerZec: 0, address: `free-${id}` };
      this.#store.createOrder(free);
      this.#store.markPaid(id);
      return this.order(workspaceId, id);
    }
    if (!this.#monitor.hasRead(BILLING_ACCOUNT)) {
      throw new Problem(503, 'chain-unavailable', 'Zcash testnet cannot be read right now. Try again in a minute.');
    }
    const { usdPerZec } = await this.#rates.current();
    const address = await this.#monitor.freshAddress(BILLING_ACCOUNT);
    this.#store.createOrder({
      id,
      workspaceId,
      product,
      listCents: LIST_PRICES[product],
      zatoshis: priceInZatoshis(LIST_PRICES[product], usdPerZec),
      usdPerZec,
      address,
    });
    return this.order(workspaceId, id);
  }

  order(workspaceId: string, orderId: string): OrderView {
    return view(this.#own(workspaceId, orderId));
  }

  orders(workspaceId: string): OrderView[] {
    return this.#store.ordersOf(workspaceId).map(view);
  }

  /** Rounds this workspace can still open without a payment. `null` means no limit. */
  freeRoundsLeft(workspaceId: string): number | null {
    return this.enabled ? Math.max(0, FREE_ROUNDS - this.#store.countFreeRounds(workspaceId)) : null;
  }

  /**
   * Decides how a new round is paid for. Returns the order that covers it, or `null` when it is
   * the free one. Runs inside the transaction that publishes the round.
   */
  takeRound(workspaceId: string, orderId: string | null): string | null {
    if (!this.enabled) return null;
    if (orderId !== null) {
      const order = this.#own(workspaceId, orderId);
      if (order.product !== 'round' || !this.#store.useOrder(orderId)) {
        throw new Problem(402, 'order-not-paid', 'This order is not paid yet or was already used.');
      }
      return orderId;
    }
    if (this.freeRoundsLeft(workspaceId) === 0) {
      throw new Problem(402, 'payment-required', 'The first round is free. This one needs a payment.');
    }
    return null;
  }

  /** Called after each read of the chain. */
  onRead(): void {
    const open = this.#store.openOrders();
    if (open.length === 0) return;
    const payments = this.#store.payments(BILLING_ACCOUNT).filter((payment) => payment.height !== null);
    for (const order of open) {
      const receiver = receiverHex(order.address);
      const own = payments.filter((payment) => payment.receiver !== null && payment.receiver === receiver);
      const received = own.reduce((total, payment) => total + payment.amount, 0);
      if (own.length === 0 || received === order.received) continue;
      const paid = received >= order.zatoshis;
      this.#store.recordPayment(order.id, received, own.at(-1)!.txid, paid);
      this.#log.info(paid ? 'Order paid' : 'Order partly paid');
    }
  }

  #own(workspaceId: string, orderId: string): OrderRow {
    const order = this.#store.order(orderId);
    if (!order || order.workspace_id !== workspaceId) throw notFound('The order');
    return order;
  }
}

function view(order: OrderRow): OrderView {
  const status = order.used_at ? 'used' : order.paid_at ? 'paid' : order.received > 0 ? 'partial' : 'waiting';
  const due = Math.max(0, order.zatoshis - order.received);
  return {
    id: order.id,
    product: order.product,
    listCents: order.list_cents,
    zatoshis: order.zatoshis,
    usdPerZec: order.usd_per_zec,
    address: order.address,
    uri:
      order.zatoshis === 0
        ? ''
        : paymentUri({
            address: order.address,
            amount: BigInt(due || order.zatoshis),
            label: 'Qalyp Proof',
            message: PRODUCT_NAMES[order.product],
          }),
    status,
    received: order.received,
    txid: order.txid,
    createdAt: order.created_at,
  };
}
