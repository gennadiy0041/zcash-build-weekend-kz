import { ed25519 } from '@noble/curves/ed25519.js';
import { fromBase64url, isBase64url, toBase64url, utf8 } from './bytes.ts';
import { PROTOCOL } from './manifest.ts';

/**
 * A record is the text memo of a shielded payment to the round's address:
 *
 *   QP1.R.<deadline>.<commitment>.<buyer key>.<signature>                the buyer seals the round
 *   QP1.B.<version>.<round>.<commitment>.<supplier key>.<signature>      a supplier seals a bid
 *
 * Keys, commitments and signatures are unpadded base64url. The signature covers everything
 * before it, so nobody else, including the server, can create a record for that key.
 *
 * The version is 1 for the first bid of a supplier and grows with each new one. Because it is
 * signed, nobody can change which bid counts by sending an older record later.
 */
export type RoundRecord = { kind: 'round'; deadline: number; commitment: string; key: string };
export type BidRecord = { kind: 'bid'; version: number; round: string; commitment: string; key: string };
export type Record = RoundRecord | BidRecord;

/** Zcash memo capacity (ZIP 302). A bid record uses 226 bytes. */
export const MEMO_CAPACITY = 512;
export const MAX_VERSION = 999;

const B32 = '[A-Za-z0-9_-]{43}';
const B64 = '[A-Za-z0-9_-]{86}';
const ROUND = new RegExp(`^(QP1\\.R\\.([1-9][0-9]{0,10})\\.(${B32})\\.(${B32}))\\.(${B64})$`);
const BID = new RegExp(`^(QP1\\.B\\.([1-9][0-9]{0,2})\\.(${B32})\\.(${B32})\\.(${B32}))\\.(${B64})$`);

const signedMessage = (body: string): Uint8Array => utf8(`${PROTOCOL}/record\n${body}`);

function bodyOf(record: Record): string {
  return record.kind === 'round'
    ? `QP1.R.${record.deadline}.${record.commitment}.${record.key}`
    : `QP1.B.${record.version}.${record.round}.${record.commitment}.${record.key}`;
}

/** Writes and signs a record. `secretKey` is the Ed25519 secret key behind `record.key`. */
export function signRecord(record: Record, secretKey: Uint8Array): string {
  if (
    record.kind === 'bid' &&
    !(Number.isInteger(record.version) && record.version >= 1 && record.version <= MAX_VERSION)
  ) {
    throw new Error('The version of a bid must be a number from 1 to 999');
  }
  if (toBase64url(ed25519.getPublicKey(secretKey)) !== record.key) {
    throw new Error('The signing key does not belong to this record');
  }
  const body = bodyOf(record);
  return `${body}.${toBase64url(ed25519.sign(signedMessage(body), secretKey))}`;
}

export type ParsedMemo = { ok: true; record: Record } | { ok: false; reason: 'not-a-record' | 'bad-signature' };

/**
 * Reads a memo and checks its signature. Anything that is not exactly a record is refused. Pages
 * ask for the same records every few seconds, so results are remembered: a memo never changes.
 */
export function parseMemo(memo: string): ParsedMemo {
  const known = results.get(memo);
  if (known) return known;
  if (results.size >= 20_000) results.clear();
  const result = readMemo(memo);
  results.set(memo, result);
  return result;
}
const results = new Map<string, ParsedMemo>();

function readMemo(memo: string): ParsedMemo {
  const round = ROUND.exec(memo);
  const bid = round ? null : BID.exec(memo);
  const [body, number, ...rest] = (round ?? bid ?? []).slice(1) as [string, string, ...string[]];
  const signature = rest.pop();
  if (!signature || !rest.every((value) => isBase64url(value, 32))) return { ok: false, reason: 'not-a-record' };
  const [first, second, third] = rest as [string, string, string];
  const record: Record = round
    ? { kind: 'round', deadline: Number(number), commitment: first, key: second }
    : { kind: 'bid', version: Number(number), round: first, commitment: second, key: third };
  return verifySignature(body, record.key, signature) ? { ok: true, record } : { ok: false, reason: 'bad-signature' };
}

/** The signed version number of a bid record, or 0 for any other text. */
export function versionOf(memo: string): number {
  const parsed = parseMemo(memo);
  return parsed.ok && parsed.record.kind === 'bid' ? parsed.record.version : 0;
}

function verifySignature(body: string, key: string, signature: string): boolean {
  try {
    return ed25519.verify(fromBase64url(signature), signedMessage(body), fromBase64url(key), {
      zip215: false,
    });
  } catch {
    return false;
  }
}
