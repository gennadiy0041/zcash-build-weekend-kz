/**
 * Decoding of Unified Addresses and Unified Viewing Keys (ZIP 316): Bech32m, then the inverse of
 * F4Jumble, then a list of typed items.
 *
 * Spec: https://zips.z.cash/zip-0316
 */
import { blake2bPersonal, concatBytes, equalBytes, Reader, utf8ToBytes } from './bytes.ts';

export type Network = 'main' | 'test';
export type UnifiedKind = 'address' | 'full-viewing-key' | 'incoming-viewing-key';

/** Item type codes this package cares about. */
export const Typecode = { P2pkh: 0x00, P2sh: 0x01, Sapling: 0x02, Orchard: 0x03 } as const;

export interface UnifiedEncoding {
  kind: UnifiedKind;
  network: Network;
  items: ReadonlyMap<number, Uint8Array>;
}

/** Human-readable parts: ZIP 316 revision 0 first, then revision 2. Testnet appends "test". */
const PREFIXES: Record<string, { kind: UnifiedKind; revision: 0 | 2 }> = {
  u: { kind: 'address', revision: 0 },
  zu: { kind: 'address', revision: 2 },
  tu: { kind: 'address', revision: 2 },
  uview: { kind: 'full-viewing-key', revision: 0 },
  uvf: { kind: 'full-viewing-key', revision: 2 },
  uivk: { kind: 'incoming-viewing-key', revision: 0 },
  uvi: { kind: 'incoming-viewing-key', revision: 2 },
};

/** Item sizes in bytes, indexed by type code. P2SH viewing keys have no fixed size. */
const ITEM_LENGTHS: Record<UnifiedKind, readonly (number | undefined)[]> = {
  address: [20, 20, 43, 43],
  'full-viewing-key': [65, undefined, 128, 96],
  'incoming-viewing-key': [65, undefined, 64, 64],
};

const BECH32_ALPHABET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32_GENERATOR = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const BECH32M_CONSTANT = 0x2bc830a3;

function bech32Polymod(values: Iterable<number>): number {
  let checksum = 1;
  for (const value of values) {
    const top = checksum >>> 25;
    checksum = ((checksum & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) checksum ^= BECH32_GENERATOR[i]!;
  }
  return checksum >>> 0;
}

/** Bech32m (BIP 350) without the 90-character limit, which ZIP 316 lifts. */
function decodeBech32m(text: string): { prefix: string; bytes: Uint8Array } {
  if (text !== text.toLowerCase() && text !== text.toUpperCase()) throw new Error('mixed-case encoding');
  const lower = text.toLowerCase();
  const separator = lower.lastIndexOf('1');
  if (separator < 1 || lower.length - separator < 7) throw new Error('not a Bech32m string');
  const prefix = lower.slice(0, separator);
  const values = Array.from(lower.slice(separator + 1), (character) => {
    const value = BECH32_ALPHABET.indexOf(character);
    if (value < 0) throw new Error('invalid Bech32m character');
    return value;
  });
  const prefixCodes = Array.from(prefix, (character) => character.charCodeAt(0));
  const expanded = [...prefixCodes.map((c) => c >> 5), 0, ...prefixCodes.map((c) => c & 31), ...values];
  if (bech32Polymod(expanded) !== BECH32M_CONSTANT) throw new Error('wrong Bech32m checksum');

  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const value of values.slice(0, -6)) {
    buffer = ((buffer << 5) | value) & 0xfff;
    bits += 5;
    if (bits >= 8) bytes.push((buffer >> (bits -= 8)) & 0xff);
  }
  if (bits >= 5 || (buffer & ((1 << bits) - 1)) !== 0) throw new Error('invalid Bech32m padding');
  return { prefix, bytes: Uint8Array.from(bytes) };
}

function xor(a: Uint8Array, b: Uint8Array): Uint8Array {
  return a.map((byte, i) => byte ^ b[i]!);
}

/** The inverse of F4Jumble, the unkeyed 4-round Feistel construction of ZIP 316. */
export function f4JumbleInverse(message: Uint8Array): Uint8Array {
  if (message.length < 38 || message.length > 4194368) throw new Error('F4Jumble input length out of range');
  const leftLength = Math.min(64, message.length >> 1);
  const rightLength = message.length - leftLength;
  const h = (round: number, input: Uint8Array) =>
    blake2bPersonal(concatBytes(utf8ToBytes('UA_F4Jumble_H'), Uint8Array.of(round, 0, 0)), leftLength, input);
  const g = (round: number, input: Uint8Array) => {
    const blocks: Uint8Array[] = [];
    for (let j = 0; j * 64 < rightLength; j++) {
      const personal = concatBytes(utf8ToBytes('UA_F4Jumble_G'), Uint8Array.of(round, j & 0xff, j >> 8));
      blocks.push(blake2bPersonal(personal, 64, input));
    }
    return concatBytes(...blocks).subarray(0, rightLength);
  };
  const c = message.subarray(0, leftLength);
  const d = message.subarray(leftLength);
  const y = xor(c, h(1, d));
  const x = xor(d, g(1, y));
  const a = xor(y, h(0, x));
  const b = xor(x, g(0, a));
  return concatBytes(a, b);
}

/**
 * Decodes any ZIP 316 string. Throws if the encoding is malformed or breaks the rules on which items
 * may appear together. Of the items themselves only the length is checked.
 */
export function decodeUnified(text: string): UnifiedEncoding {
  const { prefix, bytes } = decodeBech32m(text);
  const network: Network = prefix.endsWith('test') ? 'test' : 'main';
  const known = PREFIXES[network === 'test' ? prefix.slice(0, -4) : prefix];
  if (!known) throw new Error(`unknown unified encoding prefix "${prefix}"`);

  const unjumbled = f4JumbleInverse(bytes);
  const padding = new Uint8Array(16);
  padding.set(utf8ToBytes(prefix));
  if (!equalBytes(unjumbled.subarray(-16), padding)) throw new Error('wrong unified encoding padding');

  const reader = new Reader(unjumbled.subarray(0, -16));
  const items = new Map<number, Uint8Array>();
  let previous = -1;
  while (reader.remaining > 0) {
    const typecode = reader.compactSize();
    if (typecode <= previous) throw new Error('unified items are duplicated or out of order');
    previous = typecode;
    // 0xE0..0xFC must be understood. 0xE0/0xE1 (expiry) only exist from revision 2 and limit senders.
    const isExpiry = typecode === 0xe0 || typecode === 0xe1;
    if (typecode >= 0xe0 && typecode <= 0xfc && !(isExpiry && known.revision === 2)) {
      throw new Error(`unsupported mandatory item 0x${typecode.toString(16)}`);
    }
    const item = reader.take(reader.compactSize());
    const expectedLength = ITEM_LENGTHS[known.kind][typecode];
    if (expectedLength && item.length !== expectedLength) throw new Error('unified item has the wrong length');
    items.set(typecode, item);
  }
  const has = (typecode: number) => items.has(typecode);
  if (has(Typecode.P2pkh) && has(Typecode.P2sh)) throw new Error('both P2PKH and P2SH items present');
  if (known.revision === 0 && !has(Typecode.Sapling) && !has(Typecode.Orchard)) throw new Error('no shielded item');
  if (prefix.startsWith('zu') && (has(Typecode.P2pkh) || has(Typecode.P2sh))) {
    throw new Error('transparent item in a shielded-only address');
  }
  return { kind: known.kind, network, items };
}

/**
 * The raw 43-byte Orchard receiver (11-byte diversifier, then 32-byte pk_d) of a Unified Address.
 * Orchard and Ironwood share receivers: one address receives in both pools (ZIP 229).
 */
export function orchardReceiver(unifiedAddress: string): Uint8Array {
  const { kind, items } = decodeUnified(unifiedAddress);
  const receiver = items.get(Typecode.Orchard);
  if (kind !== 'address' || !receiver) throw new Error('not a Unified Address with an Orchard receiver');
  return receiver;
}
