/**
 * The Pallas curve as Zcash uses it: encodings, and hashing to the curve.
 *
 * Spec: Zcash protocol specification §5.4.9.6 (Pallas and Vesta), §5.4.9.7 (coordinate extractor),
 * §5.4.9.8 (group hash), §5.4.1.6 (DiversifyHash). https://zips.z.cash/protocol/protocol.pdf
 */
import { createHasher, isogenyMap, mapToCurveSimpleSWU } from '@noble/curves/abstract/hash-to-curve.js';
import { Field } from '@noble/curves/abstract/modular.js';
import { weierstrass, type WeierstrassPoint } from '@noble/curves/abstract/weierstrass.js';
import { blake2b } from '@noble/hashes/blake2.js';

import { bytesToNumberLE, numberToBytesLE } from './bytes.ts';

/** The base field, where point coordinates live. Its order is q_P. */
const Fp = Field(0x40000000000000000000000000000000224698fc094cf91b992d30ed00000001n);
/** The scalar field. Its order r_P is the prime order of the group, slightly larger than q_P. */
const Fq = Field(0x40000000000000000000000000000000224698fc0994a8dd8c46eb2100000001n);

/** y^2 = x^3 + 5 over Fp. The order is prime, so there is no cofactor to worry about. */
export const Pallas = weierstrass<bigint>(
  { p: Fp.ORDER, n: Fq.ORDER, h: 1n, a: 0n, b: 5n, Gx: Fp.ORDER - 1n, Gy: 2n },
  { Fp, Fn: Fq },
);
export type PallasPoint = WeierstrassPoint<bigint>;

const SIGN_BIT = 1n << 255n;

/** repr_P: x in little-endian, with the parity of y in the top bit. The identity is 32 zero bytes. */
export function encodePoint(point: PallasPoint): Uint8Array {
  if (point.is0()) return new Uint8Array(32);
  const { x, y } = point.toAffine();
  return numberToBytesLE((y & 1n) === 1n ? x | SIGN_BIT : x, 32);
}

/**
 * abst_P. Returns null for anything that is not a point, and for the identity, which is never valid
 * for the values this package decodes (pk_d, ak, epk).
 */
export function decodePoint(bytes: Uint8Array): PallasPoint | null {
  if (bytes.length !== 32) return null;
  const encoded = bytesToNumberLE(bytes);
  const x = encoded & (SIGN_BIT - 1n);
  if (x >= Fp.ORDER) return null;
  let y: bigint;
  try {
    y = Fp.sqrt(Fp.add(Fp.mul(Fp.sqr(x), x), 5n));
  } catch {
    return null; // x^3 + 5 is not a square. This covers x = 0, the encoding of the identity.
  }
  const isOdd = (y & 1n) === 1n;
  return Pallas.fromAffine({ x, y: isOdd === encoded >= SIGN_BIT ? y : Fp.neg(y) });
}

/** Extract_P: the x coordinate, with the identity mapped to 0. */
export function extractX(point: PallasPoint): bigint {
  return point.is0() ? 0n : point.toAffine().x;
}

function decodeCanonical(bytes: Uint8Array, order: bigint): bigint | null {
  if (bytes.length !== 32) return null;
  const value = bytesToNumberLE(bytes);
  return value < order ? value : null;
}
/** Little-endian decoding of a base field element, or null if it is not reduced. */
export const decodeBase = (bytes: Uint8Array): bigint | null => decodeCanonical(bytes, Fp.ORDER);
/** Little-endian decoding of a scalar, or null if it is not reduced. */
export const decodeScalar = (bytes: Uint8Array): bigint | null => decodeCanonical(bytes, Fq.ORDER);

/** ToBase^Orchard: reduces 64 uniform bytes to a base field element. */
export const toBase = (bytes: Uint8Array): bigint => bytesToNumberLE(bytes) % Fp.ORDER;
/** ToScalar^Orchard: reduces 64 uniform bytes to a scalar. */
export const toScalar = (bytes: Uint8Array): bigint => bytesToNumberLE(bytes) % Fq.ORDER;

/*
 * GroupHash^P is RFC 9380 hash_to_curve: BLAKE2b-512 in XMD mode, the simplified SWU map onto an
 * isogenous curve (y^2 = x^3 + A x + 1265, Z = -13), then a degree-3 isogeny back to Pallas.
 * The isogeny constants are those of §5.4.9.8, grouped by polynomial, lowest degree first.
 */
const mapToIsogenousCurve = mapToCurveSimpleSWU(Fp, {
  A: 0x18354a2eb0ea8c9c49be2d7258370742b74134581a27a59f92bb4b0b657a014bn,
  B: 1265n,
  Z: Fp.neg(13n),
});
const isogeny = isogenyMap(Fp, [
  [
    0x1c71c71c71c71c71c71c71c71c71c71c8102eea8e7b06eb6eebec06955555580n,
    0x17329b9ec525375398c7d7ac3d98fd13380af066cfeb6d690eb64faef37ea4f7n,
    0x3509afd51872d88e267c7ffa51cf412a0f93b82ee4b994958cf863b02814fb76n,
    0x0e38e38e38e38e38e38e38e38e38e38e4081775473d8375b775f6034aaaaaaabn,
  ],
  [
    0x325669becaecd5d11d13bf2a7f22b105b4abf9fb9a1fc81c2aa3af1eae5b6604n,
    0x1d572e7ddc099cff5a607fcce0494a799c434ac1c96b6980c47f2ab668bcd71fn,
    1n,
  ],
  [
    0x025ed097b425ed097b425ed097b425ed0ac03e8e134eb3e493e53ab371c71c4fn,
    0x3fb98ff0d2ddcadd303216cce1db9ff11765e924f745937802e2be87d225b234n,
    0x1a84d7ea8c396c47133e3ffd28e7a09507c9dc17725cca4ac67c31d8140a7dbbn,
    0x1a12f684bda12f684bda12f684bda12f7642b01ad461bad25ad985b5e38e38e4n,
  ],
  [
    0x40000000000000000000000000000000224698fc094cf91b992d30ecfffffde5n,
    0x17033d3c60c68173573b3d7f7d681310d976bbfabbc5661d4d90ab820b12320an,
    0x0c02c5bcca0e6b7f0790bfb3506defb65941a3a4a97aa1b35a28279b1d1b42aen,
    1n,
  ],
]);
const hasher = createHasher(
  Pallas,
  ([u]) => {
    const { x, y } = mapToIsogenousCurve(u!);
    return isogeny(x, y);
  },
  // k = 256 makes hash_to_field consume 64 bytes per element, as §5.4.9.8 prescribes.
  { DST: 'always overridden', p: Fp.ORDER, m: 1, k: 256, expand: 'xmd', hash: blake2b },
);

/** GroupHash^P(domain, message). */
export function groupHash(domain: string, message: Uint8Array): PallasPoint {
  return hasher.hashToCurve(message, { DST: `${domain}-pallas_XMD:BLAKE2b_SSWU_RO_` });
}

/** DiversifyHash^Orchard: turns the 11-byte diversifier of an address into its base point g_d. */
export function diversifyHash(diversifier: Uint8Array): PallasPoint {
  const base = groupHash('z.cash:Orchard-gd', diversifier);
  return base.is0() ? groupHash('z.cash:Orchard-gd', new Uint8Array()) : base;
}
