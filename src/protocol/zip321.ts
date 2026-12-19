import { fromBase64url, fromUtf8, toBase64url, utf8 } from './bytes.ts';
import { MEMO_CAPACITY } from './memo.ts';

/** Smallest units per coin. */
export const ZATOSHIS = 100_000_000n;

/** Formats zatoshis as a decimal amount without trailing zeros: `1000n` is `0.00001`. */
export function formatAmount(zatoshis: bigint): string {
  if (zatoshis < 0n) throw new Error('An amount cannot be negative');
  const fraction = (zatoshis % ZATOSHIS).toString().padStart(8, '0').replace(/0+$/, '');
  const whole = (zatoshis / ZATOSHIS).toString();
  return fraction ? `${whole}.${fraction}` : whole;
}

export type PaymentRequest = { address: string; amount: bigint; memo?: string };

/** Reads a payment request with one payment, as `paymentUri` writes it. */
export function parsePaymentUri(uri: string): PaymentRequest {
  const match = /^zcash:([a-z0-9]+)\?(.+)$/.exec(uri);
  if (!match) throw new Error('This is not a Zcash payment link');
  const fields = new URLSearchParams(match[2]);
  for (const key of fields.keys()) {
    if (!['amount', 'memo', 'label', 'message'].includes(key))
      throw new Error(`This link uses "${key}", which is not supported`);
  }
  const amount = /^(\d{1,8})(?:\.(\d{1,8}))?$/.exec(fields.get('amount') ?? '');
  if (!amount) throw new Error('The link has no valid amount');
  const memo = fields.get('memo');
  return {
    address: match[1]!,
    amount: BigInt(amount[1]!) * ZATOSHIS + BigInt((amount[2] ?? '').padEnd(8, '0')),
    ...(memo === null ? {} : { memo: fromUtf8(fromBase64url(memo)) }),
  };
}

/**
 * ZIP 321 payment request with one shielded payment. Wallets open it as a link or a QR code
 * and show the address, the amount and the memo before anything is paid.
 */
export function paymentUri(payment: PaymentRequest & { label?: string; message?: string }): string {
  if (!/^[a-z0-9]+$/.test(payment.address)) throw new Error('Unexpected characters in the address');
  const parameters = [`amount=${formatAmount(payment.amount)}`];
  if (payment.memo !== undefined) {
    const memo = utf8(payment.memo);
    if (memo.length > MEMO_CAPACITY) throw new Error(`A memo holds at most ${MEMO_CAPACITY} bytes`);
    parameters.push(`memo=${toBase64url(memo)}`);
  }
  if (payment.label) parameters.push(`label=${encodeURIComponent(payment.label)}`);
  if (payment.message) parameters.push(`message=${encodeURIComponent(payment.message)}`);
  return `zcash:${payment.address}?${parameters.join('&')}`;
}
