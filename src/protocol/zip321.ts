import { toBase64url, utf8 } from './bytes.ts';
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

/**
 * ZIP 321 payment request with one shielded payment. Wallets open it as a link or a QR code
 * and show the address, the amount and the memo before anything is paid.
 */
export function paymentUri(payment: { address: string; amount: bigint; memo?: string; label?: string; message?: string }): string {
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
