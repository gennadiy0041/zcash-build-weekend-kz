/**
 * Parser for Zcash transactions of versions 5, 6 and 7.
 *
 * It keeps the raw slices, because the transaction id is a hash over them. Proofs and signatures are
 * skipped: they are not part of the id, and full nodes checked them before mining the transaction.
 *
 * Spec: ZIP 225 (v5) https://zips.z.cash/zip-0225, ZIP 229 (v6) https://zips.z.cash/zip-0229 and
 * ZIP 248 (v7) https://zips.z.cash/zip-0248
 */
import { bytesToNumberLE, concatBytes, Reader } from './bytes.ts';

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
  /** Empty in version 7, which lists the balances of all bundles in one place. */
  valueBalance: Uint8Array;
  /** Empty in version 7, where it belongs to the proofs. */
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
  /** Empty in version 7, like the one of an action bundle. */
  valueBalance: Uint8Array;
  anchor: Uint8Array | null;
}

export interface TransparentBundle {
  prevouts: Uint8Array[];
  sequences: Uint8Array[];
  outputs: Uint8Array[];
  /** Post-quantum inputs and outputs as they are encoded. Only version 7 has them. */
  postQuantum: Uint8Array;
  /** Only in version 7, and only with inputs. Older versions have it in the header. */
  lockTime: Uint8Array;
}

/** What only version 7 has: a map of balances, and a map of bundles with their types. */
export interface Envelope {
  /** Entries of the map of balances, as they are encoded. */
  balances: Uint8Array[];
  /** Type and variant of each bundle as they are encoded, in the order of the transaction. */
  bundles: { type: number; id: Uint8Array }[];
  /** The bundle that makes a transaction a coinbase transaction, as it is encoded. */
  coinbase: Uint8Array | null;
}

export interface Transaction {
  version: 5 | 6 | 7;
  consensusBranchId: number;
  /** Version, version group and branch id, then lock time (before version 7) and expiry height. */
  header: Uint8Array;
  transparent: TransparentBundle;
  sapling: SaplingBundle | null;
  orchard: ActionBundle | null;
  ironwood: ActionBundle | null;
  /** `null` before version 7. */
  envelope: Envelope | null;
}

const VERSION_GROUPS = new Map<number, 5 | 6 | 7>([
  [0x26a7270a, 5],
  [0xd884b698, 6],
  [0x8787a320, 7],
]);

/** Types of bundles in version 7. Variant 0 is the only one of each. */
export const BUNDLE = { transparent: 0, coinbase: 1, sapling: 2, orchard: 3, ironwood: 4 } as const;

const NOTHING = new Uint8Array();

/** Reads `count` elements, refusing counts that cannot fit in the remaining bytes. */
function readMany<T>(reader: Reader, count: number, minimumSize: number, read: () => T): T[] {
  if (count * minimumSize > reader.remaining) throw new RangeError('unexpected end of data');
  return Array.from({ length: count }, read);
}

const readOutput = (reader: Reader) => () =>
  reader.capture(() => {
    reader.take(8); // value
    reader.take(reader.compactSize()); // scriptPubKey
  });

function readSaplingEffects(reader: Reader): Pick<SaplingBundle, 'spends' | 'outputs'> {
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
  return { spends, outputs };
}

function readSapling(reader: Reader): SaplingBundle | null {
  const { spends, outputs } = readSaplingEffects(reader);
  if (spends.length + outputs.length === 0) return null;
  const valueBalance = reader.take(8);
  const anchor = spends.length > 0 ? reader.take(32) : null;
  reader.take((192 + 64) * spends.length + 192 * outputs.length + 64); // proofs and signatures
  return { spends, outputs, valueBalance, anchor };
}

function readActions(reader: Reader): Action[] {
  return readMany(reader, reader.compactSize(), 820, () => ({
    cvNet: reader.take(32),
    nullifier: reader.take(32),
    rk: reader.take(32),
    cmx: reader.take(32),
    ephemeralKey: reader.take(32),
    encCiphertext: reader.take(580),
    outCiphertext: reader.take(80),
  }));
}

function readActionBundle(reader: Reader): ActionBundle | null {
  const actions = readActions(reader);
  if (actions.length === 0) return null;
  const flags = reader.take(1);
  const valueBalance = reader.take(8);
  const anchor = reader.take(32);
  reader.take(reader.compactSize()); // aggregated Halo 2 proof
  reader.take(64 * actions.length + 64); // spend authorization signatures and the binding signature
  return { actions, flags, valueBalance, anchor };
}

/** Parses a complete transaction. Throws if its version is unknown, or if a byte is missing or left over. */
export function parseTransaction(raw: Uint8Array): Transaction {
  const reader = new Reader(raw);
  const start = reader.take(16);
  const field = (index: number) => Number(bytesToNumberLE(start.subarray(4 * index, 4 * index + 4)));
  const version = VERSION_GROUPS.get(field(1));
  if (!version || field(0) !== 0x80000000 + version) {
    throw new Error('unsupported transaction format: only v5, v6 and v7 are implemented');
  }
  const consensusBranchId = field(2);
  const contents = version === 7 ? readEnvelope(reader) : readLists(reader, version);
  if (reader.remaining !== 0) throw new Error('trailing bytes after the transaction');
  const header = version === 7 ? start : raw.subarray(0, 20);
  return { version, consensusBranchId, header, ...contents };
}

type Contents = Omit<Transaction, 'version' | 'consensusBranchId' | 'header'>;

/** Versions 5 and 6: one list after the other, with a fixed place for each. */
function readLists(reader: Reader, version: 5 | 6): Contents {
  reader.take(4); // expiry height, the last field of the header
  const prevouts: Uint8Array[] = [];
  const sequences: Uint8Array[] = [];
  readMany(reader, reader.compactSize(), 41, () => {
    prevouts.push(reader.take(36));
    reader.take(reader.compactSize()); // scriptSig: authorizing data, not part of the id
    sequences.push(reader.take(4));
  });
  const outputs = readMany(reader, reader.compactSize(), 9, readOutput(reader));
  return {
    transparent: { prevouts, sequences, outputs, postQuantum: NOTHING, lockTime: NOTHING },
    sapling: readSapling(reader),
    orchard: readActionBundle(reader),
    ironwood: version === 6 ? readActionBundle(reader) : null,
    envelope: null,
  };
}

/**
 * Version 7: three maps with one entry for each kind of bundle. The first has the balances, the
 * second the effects, the third proofs and signatures. A wallet can read the envelope of a bundle it
 * does not know, but without that bundle's own hash it cannot compute the id, so we refuse it.
 */
function readEnvelope(reader: Reader): Contents {
  const { sapling, orchard, ironwood, transparent, coinbase } = BUNDLE;
  const balances = readMap(reader, () => reader.take(8));
  const entries = readMap(reader, () => reader.take(reader.compactSize()));
  readMap(reader, () => reader.take(reader.compactSize())); // proofs and signatures
  const known: number[] = Object.values(BUNDLE);
  if (entries.some(({ type, variant }) => !known.includes(type) || variant !== 0)) {
    throw new Error('unsupported bundle in a v7 transaction');
  }
  const read = <T>(wanted: number, parse: (data: Reader) => T): T | null => {
    const entry = entries.find(({ type }) => type === wanted);
    if (!entry) return null;
    const data = new Reader(entry.data);
    const bundle = parse(data);
    if (data.remaining !== 0) throw new Error('trailing bytes after a bundle');
    return bundle;
  };
  const readPool = (data: Reader): ActionBundle => ({
    actions: readActions(data),
    flags: data.take(1),
    valueBalance: NOTHING,
    anchor: NOTHING,
  });
  return {
    transparent: read(transparent, readTransparentEffects) ?? {
      prevouts: [],
      sequences: [],
      outputs: [],
      postQuantum: NOTHING,
      lockTime: NOTHING,
    },
    sapling: read(sapling, (data) => ({ ...readSaplingEffects(data), valueBalance: NOTHING, anchor: null })),
    orchard: read(orchard, readPool),
    ironwood: read(ironwood, readPool),
    envelope: {
      balances: balances.map(({ id, data }) => concatBytes(id, data)),
      bundles: entries.map(({ type, id }) => ({ type, id })),
      coinbase: read(coinbase, (data) => data.take(data.remaining)),
    },
  };
}

/** Entries must come in the order of their types, each type once. */
function readMap(reader: Reader, readData: () => Uint8Array) {
  let last = -1;
  return readMany(reader, reader.compactSize(), 3, () => {
    let type = 0;
    let variant = 0;
    const id = reader.capture(() => {
      type = reader.compactSize();
      variant = reader.compactSize();
    });
    if (type <= last) throw new Error('bundles of a v7 transaction are out of order');
    last = type;
    return { type, variant, id, data: readData() };
  });
}

function readTransparentEffects(reader: Reader): TransparentBundle {
  const prevouts: Uint8Array[] = [];
  const sequences: Uint8Array[] = [];
  readMany(reader, reader.compactSize(), 40, () => {
    prevouts.push(reader.take(36));
    sequences.push(reader.take(4));
  });
  const outputs = readMany(reader, reader.compactSize(), 9, readOutput(reader));
  // The rest is covered by the id byte for byte, so its parts do not matter here.
  const rest = reader.take(reader.remaining);
  const inputs = prevouts.length + new Reader(rest).compactSize();
  const postQuantum = rest.subarray(0, rest.length - (inputs > 0 ? 4 : 0));
  return { prevouts, sequences, outputs, postQuantum, lockTime: rest.subarray(postQuantum.length) };
}
