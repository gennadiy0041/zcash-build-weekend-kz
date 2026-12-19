/**
 * Orchard-protocol notes: the plaintext format, the values derived from it, and the note commitment.
 *
 * The two pools use the same curve, key agreement and KDF personalisation. Ironwood differs in two
 * places only (ZIP 2005, https://zips.z.cash/zip-2005):
 *
 *   |                     | Orchard                        | Ironwood                                     |
 *   | ------------------- | ------------------------------ | -------------------------------------------- |
 *   | plaintext lead byte | 0x02                           | 0x03                                         |
 *   | rcm = ToScalar(...) | PRF^expand_rseed([05] || rho)  | PRF^expand_rseed([0B] || g_d || pk_d || v || |
 *   |                     |                                |                  rho || psi)                |
 *
 * esk ([04] || rho) and psi ([09] || rho) are derived the same way in both. Because rcm differs, the
 * same note has a different commitment in each pool.
 */
import { bytesToNumberLE, numberToBytesLE, prfExpand } from './bytes.ts';
import { decodeBase, toBase, toScalar } from './pallas.ts';
import { packBits, sinsemillaShortCommit } from './sinsemilla.ts';
import type { Pool } from './transaction.ts';

export interface NotePlaintext {
  leadByte: number;
  diversifier: Uint8Array;
  /** Amount in zatoshi. */
  value: bigint;
  rseed: Uint8Array;
  memo: Uint8Array;
}

/** The only lead byte each pool accepts. The sets are disjoint on purpose. */
export const LEAD_BYTE: Record<Pool, number> = { orchard: 0x02, ironwood: 0x03 };

/** Layout (§5.5): lead byte 1, diversifier 11, value 8, rseed 32, memo 512. */
export function parseNotePlaintext(bytes: Uint8Array): NotePlaintext {
  if (bytes.length !== 564) throw new RangeError('a note plaintext is 564 bytes');
  return {
    leadByte: bytes[0]!,
    diversifier: bytes.slice(1, 12),
    value: bytesToNumberLE(bytes.subarray(12, 20)),
    rseed: bytes.slice(20, 52),
    memo: bytes.slice(52),
  };
}

/** The ephemeral secret key is not free: since ZIP 212 it must come from the note's own rseed. */
export function deriveEsk(rseed: Uint8Array, rho: Uint8Array): bigint {
  return toScalar(prfExpand(rseed, 0x04, rho));
}

/**
 * Recomputes cmx, the note commitment that the transaction publishes.
 * `gD` and `pkD` are encoded points; `rho` is the nullifier of the same Action.
 * Returns null if the inputs cannot form a valid commitment.
 */
export function noteCommitment(
  pool: Pool,
  gD: Uint8Array,
  pkD: Uint8Array,
  value: bigint,
  rho: Uint8Array,
  rseed: Uint8Array,
): Uint8Array | null {
  const rhoElement = decodeBase(rho);
  if (rhoElement === null) return null;
  const psi = toBase(prfExpand(rseed, 0x09, rho));
  const rcm = toScalar(
    pool === 'orchard'
      ? prfExpand(rseed, 0x05, rho)
      : prfExpand(rseed, 0x0b, gD, pkD, numberToBytesLE(value, 8), rho, numberToBytesLE(psi, 32)),
  );
  const message = packBits(
    [bytesToNumberLE(gD), 256],
    [bytesToNumberLE(pkD), 256],
    [value, 64],
    [rhoElement, 255],
    [psi, 255],
  );
  const cmx = sinsemillaShortCommit('z.cash:Orchard-NoteCommit', message, rcm);
  return cmx === null ? null : numberToBytesLE(cmx, 32);
}

/** Keeps a byte order mark like the wallet library. Otherwise one memo would have two texts. */
const memoDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** The text of a memo, or null if the memo is empty or not text (ZIP 302). */
export function memoText(memo: Uint8Array): string | null {
  if (memo[0]! > 0xf4) return null;
  let end = memo.length;
  while (end > 0 && memo[end - 1] === 0) end--;
  try {
    return memoDecoder.decode(memo.subarray(0, end));
  } catch {
    return null;
  }
}
