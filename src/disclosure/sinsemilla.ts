/**
 * Sinsemilla, the hash behind Orchard-protocol note commitments.
 *
 * Spec: Zcash protocol specification §5.4.1.9 (Sinsemilla hash) and §5.4.8.4 (Sinsemilla commitments).
 * https://zips.z.cash/protocol/protocol.pdf#concretesinsemillahash
 */
import { u32le, utf8ToBytes } from './bytes.ts';
import { extractX, groupHash, Pallas, type PallasPoint } from './pallas.ts';

/** A bit string. Bit 0 of `value` is the first bit, which is how Zcash orders little-endian data. */
export interface BitString {
  value: bigint;
  length: number;
}

/** Concatenates integers, each taking a fixed number of bits. */
export function packBits(...parts: [value: bigint, length: number][]): BitString {
  let value = 0n;
  let length = 0;
  for (const [part, bits] of parts) {
    if (part < 0n || part >> BigInt(bits) !== 0n) throw new RangeError('value does not fit its bit length');
    value |= part << BigInt(length);
    length += bits;
  }
  return { value, length };
}

/** Bits consumed per step (k), and the maximum number of steps (c). */
const K = 10;
const MAX_WORDS = 253;

// Generators are hashed to the curve on first use and kept: one costs a few milliseconds, and a note
// commitment needs at most 109 of the 1024.
const generators: (PallasPoint | undefined)[] = new Array(1 << K);
function generatorS(index: number): PallasPoint {
  return (generators[index] ??= groupHash('z.cash:SinsemillaS', u32le(index)));
}

const domainPoints = new Map<string, PallasPoint>();
function domainPoint(hashDomain: string, message: string): PallasPoint {
  const key = `${hashDomain}\n${message}`;
  let point = domainPoints.get(key);
  if (!point) domainPoints.set(key, (point = groupHash(hashDomain, utf8ToBytes(message))));
  return point;
}

/** SinsemillaHashToPoint. Returns null in the (cryptographically unreachable) exceptional cases. */
export function sinsemillaHashToPoint(domain: string, message: BitString): PallasPoint | null {
  const words = Math.ceil(message.length / K);
  if (words > MAX_WORDS) throw new RangeError('Sinsemilla message too long');
  let accumulator = domainPoint('z.cash:SinsemillaQ', domain);
  for (let i = 0; i < words; i++) {
    const s = generatorS(Number((message.value >> BigInt(i * K)) & 0x3ffn));
    // The spec computes (acc + s) + acc with an incomplete addition that fails on these inputs.
    const doubled = accumulator.double();
    const minusS = s.negate();
    if (accumulator.equals(s) || accumulator.equals(minusS) || doubled.equals(minusS)) return null;
    accumulator = doubled.add(s);
  }
  return accumulator;
}

/** SinsemillaCommit: the hash plus a blinding term. `randomness` must already be reduced mod r_P. */
export function sinsemillaCommit(domain: string, message: BitString, randomness: bigint): PallasPoint | null {
  const hash = sinsemillaHashToPoint(`${domain}-M`, message);
  if (!hash) return null;
  const blindingBase = domainPoint(`${domain}-r`, '');
  return hash.add(randomness === 0n ? Pallas.ZERO : blindingBase.multiply(randomness));
}

/** SinsemillaShortCommit: the x coordinate of the commitment. */
export function sinsemillaShortCommit(domain: string, message: BitString, randomness: bigint): bigint | null {
  const commitment = sinsemillaCommit(domain, message, randomness);
  return commitment && extractX(commitment);
}
