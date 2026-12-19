import { ed25519 } from '@noble/curves/ed25519.js';
import { fromBase64url, isBase64url, toBase64url, utf8 } from './bytes.ts';
import { PROTOCOL } from './manifest.ts';

/**
 * A record is the text memo of a shielded payment to the round's address:
 *
 *   QP1.R.<deadline>.<commitment>.<buyer key>.<signature>      the buyer seals the round
 *   QP1.B.<round>.<commitment>.<supplier key>.<signature>      a supplier seals a bid
 *
 * Keys, commitments and signatures are unpadded base64url. The signature covers everything
 * before it, so nobody else, including the server, can create a record for that key.
 */
export type RoundRecord = { kind: 'round'; deadline: number; commitment: string; key: string };
export type BidRecord = { kind: 'bid'; round: string; commitment: string; key: string };
export type Record = RoundRecord | BidRecord;

/** Zcash memo capacity (ZIP 302). A bid record uses 224 bytes. */
export const MEMO_CAPACITY = 512;

const B32 = '[A-Za-z0-9_-]{43}';
const B64 = '[A-Za-z0-9_-]{86}';
const ROUND = new RegExp(`^(QP1\\.R\\.([1-9][0-9]{0,10})\\.(${B32})\\.(${B32}))\\.(${B64})$`);
const BID = new RegExp(`^(QP1\\.B\\.(${B32})\\.(${B32})\\.(${B32}))\\.(${B64})$`);

const signedMessage = (body: string): Uint8Array => utf8(`${PROTOCOL}/record\n${body}`);

function bodyOf(record: Record): string {
  return record.kind === 'round'
    ? `QP1.R.${record.deadline}.${record.commitment}.${record.key}`
    : `QP1.B.${record.round}.${record.commitment}.${record.key}`;
}

/** Writes and signs a record. `secretKey` is the Ed25519 secret key behind `record.key`. */
export function signRecord(record: Record, secretKey: Uint8Array): string {
  if (toBase64url(ed25519.getPublicKey(secretKey)) !== record.key) {
    throw new Error('The signing key does not belong to this record');
  }
  const body = bodyOf(record);
  return `${body}.${toBase64url(ed25519.sign(signedMessage(body), secretKey))}`;
}

export type ParsedMemo =
  | { ok: true; record: Record }
  | { ok: false; reason: 'not-a-record' | 'bad-signature' };

/** Reads a memo and checks its signature. Anything that is not exactly a record is refused. */
export function parseMemo(memo: string): ParsedMemo {
  const round = ROUND.exec(memo);
  const bid = round ? null : BID.exec(memo);
  const match = round ?? bid;
  if (!match) return { ok: false, reason: 'not-a-record' };
  const [, body, reference, commitment, key, signature] = match as unknown as [string, string, string, string, string, string];
  const values = bid ? [reference, commitment, key] : [commitment, key];
  if (!values.every((value) => isBase64url(value, 32))) return { ok: false, reason: 'not-a-record' };
  const record: Record = round
    ? { kind: 'round', deadline: Number(reference), commitment, key }
    : { kind: 'bid', round: reference, commitment, key };
  return verifySignature(body, key, signature) ? { ok: true, record } : { ok: false, reason: 'bad-signature' };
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
