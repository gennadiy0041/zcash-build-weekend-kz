/** Byte helpers shared by every module. Everything works on Uint8Array, so it all runs in browsers. */
import { bytesToNumberLE, concatBytes, numberToBytesLE } from '@noble/curves/utils.js';
import { blake2b } from '@noble/hashes/blake2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';

export {
  bytesToHex,
  bytesToNumberLE,
  concatBytes,
  equalBytes,
  hexToBytes,
  numberToBytesLE,
} from '@noble/curves/utils.js';
export { utf8ToBytes };

/** Unkeyed BLAKE2b. Zcash separates its uses by the 16-byte personalisation field. */
export function blake2bPersonal(
  personalization: string | Uint8Array,
  outputLength: number,
  ...parts: Uint8Array[]
): Uint8Array {
  const personal = typeof personalization === 'string' ? utf8ToBytes(personalization) : personalization;
  return blake2b(concatBytes(...parts), { dkLen: outputLength, personalization: personal });
}

/** PRF^expand_key([domain] || data...): the 64-byte expansion behind most Zcash key and note values. */
export function prfExpand(key: Uint8Array, domain: number, ...data: Uint8Array[]): Uint8Array {
  return blake2bPersonal('Zcash_ExpandSeed', 64, key, Uint8Array.of(domain), ...data);
}

export function u32le(value: number): Uint8Array {
  return numberToBytesLE(value, 4);
}

/** Sequential reader that refuses to run past the end of its input. */
export class Reader {
  readonly #bytes: Uint8Array;
  #offset = 0;

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
  }

  get remaining(): number {
    return this.#bytes.length - this.#offset;
  }

  take(length: number): Uint8Array {
    if (length > this.remaining) throw new RangeError('unexpected end of data');
    const start = this.#offset;
    this.#offset += length;
    return this.#bytes.subarray(start, this.#offset);
  }

  /** Runs `read` and returns the raw bytes it consumed. */
  capture(read: () => void): Uint8Array {
    const start = this.#offset;
    read();
    return this.#bytes.subarray(start, this.#offset);
  }

  /** CompactSize. Non-minimal encodings and values over 0x2000000 are rejected, as Zcash requires. */
  compactSize(): number {
    const first = this.take(1)[0]!;
    if (first < 0xfd) return first;
    const width = first === 0xfd ? 2 : first === 0xfe ? 4 : 8;
    const value = bytesToNumberLE(this.take(width));
    const minimum = width === 2 ? 0xfdn : width === 4 ? 0x1_0000n : 0x1_0000_0000n;
    if (value < minimum || value > 0x2000000n) throw new RangeError('invalid CompactSize');
    return Number(value);
  }
}
