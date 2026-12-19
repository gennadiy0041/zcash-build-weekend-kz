/**
 * Parser for version 5 and version 6 Zcash transactions.
 *
 * It keeps the raw slices, because the transaction id is a hash over them. Proofs and signatures are
 * skipped: they are not part of the id, and full nodes checked them before mining the transaction.
 *
 * Spec: ZIP 225 (v5) https://zips.z.cash/zip-0225 and ZIP 229 (v6) https://zips.z.cash/zip-0229
 */
import { bytesToNumberLE, Reader } from './bytes.ts';

export type Pool = 'orchard' | 'ironwood';

/** One Orchard-protocol Action: it spends one note (nullifier) and creates one note (everything else). */
export interface Action {
  cvNet: Uint8Array;
  nullifier: Uint8Array;
  rk: Uint8Array;
  cmx: Uint8Array;
  ephemeralKey: Uint8Array;
  encCiphertext: Uint8Array;
  outCiphertext: Uint8Array;
}

export interface ActionBundle {
  actions: Action[];
  flags: Uint8Array;
  valueBalance: Uint8Array;
  anchor: Uint8Array;
}

export interface SaplingSpend {
  cv: Uint8Array;
  nullifier: Uint8Array;
  rk: Uint8Array;
}

export interface SaplingOutput {
  cv: Uint8Array;
  cmu: Uint8Array;
  ephemeralKey: Uint8Array;
  encCiphertext: Uint8Array;
  outCiphertext: Uint8Array;
}

export interface SaplingBundle {
  spends: SaplingSpend[];
  outputs: SaplingOutput[];
  valueBalance: Uint8Array;
  anchor: Uint8Array | null;
}

export interface Transaction {
  version: 5 | 6;
  consensusBranchId: number;
  /** The first 20 bytes: version, version group, branch id, lock time, expiry height. */
  header: Uint8Array;
  prevouts: Uint8Array[];
  sequences: Uint8Array[];
  transparentOutputs: Uint8Array[];
  sapling: SaplingBundle | null;
  orchard: ActionBundle | null;
  ironwood: ActionBundle | null;
}

const VERSION_GROUPS = new Map<number, 5 | 6>([
  [0x26a7270a, 5],
  [0xd884b698, 6],
]);

/** Reads `count` elements, refusing counts that cannot fit in the remaining bytes. */
function readMany<T>(reader: Reader, count: number, minimumSize: number, read: () => T): T[] {
  if (count * minimumSize > reader.remaining) throw new RangeError('unexpected end of data');
  return Array.from({ length: count }, read);
}

function readSapling(reader: Reader): SaplingBundle | null {
  const spends = readMany(reader, reader.compactSize(), 96, () => ({
    cv: reader.take(32),
    nullifier: reader.take(32),
    rk: reader.take(32),
  }));
  const outputs = readMany(reader, reader.compactSize(), 756, () => ({
    cv: reader.take(32),
    cmu: reader.take(32),
    ephemeralKey: reader.take(32),
    encCiphertext: reader.take(580),
    outCiphertext: reader.take(80),
  }));
  if (spends.length + outputs.length === 0) return null;
  const valueBalance = reader.take(8);
  const anchor = spends.length > 0 ? reader.take(32) : null;
  reader.take((192 + 64) * spends.length + 192 * outputs.length + 64); // proofs and signatures
  return { spends, outputs, valueBalance, anchor };
}

function readActionBundle(reader: Reader): ActionBundle | null {
  const actions = readMany(reader, reader.compactSize(), 820, () => ({
    cvNet: reader.take(32),
    nullifier: reader.take(32),
    rk: reader.take(32),
    cmx: reader.take(32),
    ephemeralKey: reader.take(32),
    encCiphertext: reader.take(580),
    outCiphertext: reader.take(80),
  }));
  if (actions.length === 0) return null;
  const flags = reader.take(1);
  const valueBalance = reader.take(8);
  const anchor = reader.take(32);
  reader.take(reader.compactSize()); // aggregated Halo 2 proof
  reader.take(64 * actions.length + 64); // spend authorization signatures and the binding signature
  return { actions, flags, valueBalance, anchor };
}

/** Parses a complete transaction. Throws if it is not v5/v6 or if any byte is missing or left over. */
export function parseTransaction(raw: Uint8Array): Transaction {
  const reader = new Reader(raw);
  const header = reader.take(20);
  const field = (index: number) => Number(bytesToNumberLE(header.subarray(4 * index, 4 * index + 4)));
  const version = VERSION_GROUPS.get(field(1));
  if (!version || field(0) !== 0x80000000 + version) {
    throw new Error('unsupported transaction format: only v5 and v6 are implemented');
  }

  const prevouts: Uint8Array[] = [];
  const sequences: Uint8Array[] = [];
  readMany(reader, reader.compactSize(), 41, () => {
    prevouts.push(reader.take(36));
    reader.take(reader.compactSize()); // scriptSig: authorizing data, not part of the id
    sequences.push(reader.take(4));
  });
  const transparentOutputs = readMany(reader, reader.compactSize(), 9, () =>
    reader.capture(() => {
      reader.take(8); // value
      reader.take(reader.compactSize()); // scriptPubKey
    }),
  );

  const sapling = readSapling(reader);
  const orchard = readActionBundle(reader);
  const ironwood = version === 6 ? readActionBundle(reader) : null;
  if (reader.remaining !== 0) throw new Error('trailing bytes after the transaction');
  return {
    version,
    consensusBranchId: field(2),
    header,
    prevouts,
    sequences,
    transparentOutputs,
    sapling,
    orchard,
    ironwood,
  };
}
