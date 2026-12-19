import { formatAmount } from '../../protocol/zip321.ts';

/** `19 Dec 2026, 14:05` in the time zone of this device. */
export function localTime(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** `UTC+5`, the offset of this device at the given time. */
export function zoneOf(seconds: number): string {
  const minutes = -new Date(seconds * 1000).getTimezoneOffset();
  if (minutes === 0) return 'UTC';
  const sign = minutes > 0 ? '+' : '-';
  const hours = Math.floor(Math.abs(minutes) / 60);
  const rest = Math.abs(minutes) % 60;
  return `UTC${sign}${hours}${rest ? `:${String(rest).padStart(2, '0')}` : ''}`;
}

export const clockTime = (seconds: number): string =>
  new Date(seconds * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

export const integer = (value: number): string => value.toLocaleString('en-US');

export function fileSize(bytes: number): string {
  return `${integer(bytes)} ${bytes === 1 ? 'byte' : 'bytes'}`;
}

export const dollars = (cents: number): string => {
  const digits = cents !== 0 && Math.abs(cents) < 100 ? (Math.abs(cents) < 10 ? 4 : 2) : cents % 100 === 0 ? 0 : 2;
  return `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
};

export const coins = (zatoshis: number): string => `${formatAmount(BigInt(zatoshis))} TAZ`;

export const shorten = (text: string, head = 8, tail = 6): string =>
  text.length <= head + tail + 1 ? text : `${text.slice(0, head)}…${text.slice(-tail)}`;

export const explorerLink = (txid: string): string => `https://testnet.zecblock.com/tx/${txid}`;

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${integer(count)} ${count === 1 ? one : many}`;
