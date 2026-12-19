/**
 * Orchard-protocol viewing keys. The same keys cover the Orchard and the Ironwood pool (ZIP 229).
 *
 * Spec: protocol specification §4.2.3 (Orchard key components), ZIP 32 (internal keys),
 * ZIP 316 (what a unified viewing key contains).
 */
import { blake2bPersonal, concatBytes, numberToBytesLE, prfExpand } from './bytes.ts';
import { decodeBase, decodePoint, decodeScalar, diversifyHash, encodePoint, toScalar } from './pallas.ts';
import { packBits, sinsemillaShortCommit } from './sinsemilla.ts';
import { decodeUnified, Typecode } from './unified.ts';

/** External keys belong to addresses that are handed out, internal keys to change. */
export type Scope = 'external' | 'internal';

export interface OrchardFullViewingKey {
  ak: bigint;
  nk: bigint;
  rivk: bigint;
}

/** Parses a raw 96-byte full viewing key, ak || nk || rivk, and derives the one for `scope`. */
export function parseOrchardFvk(bytes: Uint8Array, scope: Scope): OrchardFullViewingKey {
  const ak = decodeBase(bytes.subarray(0, 32));
  const nk = decodeBase(bytes.subarray(32, 64));
  const rivk = decodeScalar(bytes.subarray(64));
  if (ak === null || nk === null || rivk === null || !decodePoint(bytes.subarray(0, 32))) {
    throw new Error('invalid Orchard full viewing key');
  }
  if (scope === 'external') return { ak, nk, rivk };
  return { ak, nk, rivk: toScalar(prfExpand(bytes.subarray(64), 0x83, bytes.subarray(0, 64))) };
}

/** The outgoing viewing key lets a sender re-open the outputs it created. */
export function orchardOvk({ ak, nk, rivk }: OrchardFullViewingKey): Uint8Array {
  const expanded = prfExpand(numberToBytesLE(rivk, 32), 0x82, numberToBytesLE(ak, 32), numberToBytesLE(nk, 32));
  return expanded.subarray(32); // the first half is dk, the diversifier key
}

/** The incoming viewing key, Commit^ivk(ak, nk), opens outputs sent to the key's addresses. */
export function orchardIvk({ ak, nk, rivk }: OrchardFullViewingKey): bigint {
  const ivk = sinsemillaShortCommit('z.cash:Orchard-CommitIvk', packBits([ak, 255], [nk, 255]), rivk);
  if (!ivk) throw new Error('invalid Orchard full viewing key');
  return ivk;
}

/** The raw receiver, d || pk_d, that an incoming viewing key owns for a given diversifier. */
export function receiverFor(ivk: bigint, diversifier: Uint8Array): Uint8Array {
  return concatBytes(diversifier, encodePoint(diversifyHash(diversifier).multiply(ivk)));
}

/** The external incoming viewing key inside a unified full or incoming viewing key. */
export function incomingKey(unifiedViewingKey: string): bigint {
  const { kind, items } = decodeUnified(unifiedViewingKey);
  const item = items.get(Typecode.Orchard);
  if (kind === 'full-viewing-key' && item) return orchardIvk(parseOrchardFvk(item, 'external'));
  // A UIVK item is dk || ivk.
  const ivk = kind === 'incoming-viewing-key' && item ? decodeBase(item.subarray(32)) : null;
  if (!ivk) throw new Error('no Orchard viewing key in this string');
  return ivk;
}

/** Sapling item: ak || nk || ovk || dk. ZIP 32 derives the internal ovk from a hash of all four. */
export function saplingOvks(item: Uint8Array): Uint8Array[] {
  const internalSeed = blake2bPersonal('Zcash_SaplingInt', 32, item);
  return [item.subarray(64, 96), prfExpand(internalSeed, 0x18).subarray(32)];
}

/** P2PKH item: chain code || public key. ZIP 316 expands it into the external and internal ovk. */
export function transparentOvks(item: Uint8Array): Uint8Array[] {
  const expanded = prfExpand(item.subarray(0, 32), 0xd0, item.subarray(32));
  return [expanded.subarray(0, 32), expanded.subarray(32)];
}

/**
 * Every outgoing viewing key that a wallet holding this UFVK may have encrypted outputs to.
 *
 * Wallets built on librustzcash choose the key by what the transaction *spends*, not by the pool of
 * the output: Orchard-protocol notes first, then Sapling, then transparent coins
 * (`UnifiedFullViewingKey::select_ovk`). So all of them have to be tried.
 */
export function outgoingKeys(unifiedFullViewingKey: string): Uint8Array[] {
  const { kind, items } = decodeUnified(unifiedFullViewingKey);
  if (kind !== 'full-viewing-key') throw new Error('not a unified full viewing key');
  const orchard = items.get(Typecode.Orchard);
  const sapling = items.get(Typecode.Sapling);
  const p2pkh = items.get(Typecode.P2pkh);
  const scopes: Scope[] = ['external', 'internal'];
  return [
    ...(orchard ? scopes.map((scope) => orchardOvk(parseOrchardFvk(orchard, scope))) : []),
    ...(sapling ? saplingOvks(sapling) : []),
    ...(p2pkh ? transparentOvks(p2pkh) : []),
  ];
}
