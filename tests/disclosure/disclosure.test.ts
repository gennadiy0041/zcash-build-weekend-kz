/**
 * Offline tests. The files in tests/vectors/zcash are the official ones, unmodified, from
 * https://github.com/zcash/zcash-test-vectors/tree/6a879331667069e13b206aef42d8713fc9011ecf/test-vectors/json
 */
import { readFileSync } from 'node:fs';

import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { describe, expect, test } from 'vitest';

import {
  blake2bPersonal,
  bytesToHex,
  concatBytes,
  hexToBytes,
  numberToBytesLE,
  u32le,
  utf8ToBytes,
} from '../../src/disclosure/bytes.ts';
import {
  findReceivedOutputs,
  findSentOutputs,
  memoText,
  orchardReceiver,
  verifyDisclosure,
  type OutputDisclosure,
} from '../../src/disclosure/index.ts';
import {
  incomingKey,
  orchardIvk,
  orchardOvk,
  parseOrchardFvk,
  receiverFor,
  saplingOvks,
  transparentOvks,
} from '../../src/disclosure/keys.ts';
import { deriveEsk, noteCommitment } from '../../src/disclosure/note.ts';
import { decodePoint, diversifyHash, encodePoint, extractX, groupHash } from '../../src/disclosure/pallas.ts';
import { packBits, sinsemillaHashToPoint } from '../../src/disclosure/sinsemilla.ts';
import { parseTransaction, type Action, type Pool } from '../../src/disclosure/transaction.ts';
import { transactionId } from '../../src/disclosure/txid.ts';
import { decodeUnified, Typecode } from '../../src/disclosure/unified.ts';

type Row = Record<string, any>;

/** Loads a vector file as objects. Integers above 2^53 become strings, so that none is rounded. */
function vectors(name: string): Row[] {
  const text = readFileSync(new URL(`../vectors/zcash/${name}.json`, import.meta.url), 'utf8');
  const [, [header], ...rows] = JSON.parse(text.replace(/(?<![\w"])\d{16,}(?![\w"])/g, '"$&"'));
  const names: string[] = header.split(', ');
  expect(rows.length).toBeGreaterThan(0);
  return rows.map((row: unknown[]) => Object.fromEntries(names.map((key, i) => [key, row[i]])));
}

const ascii = (hex: string) => new TextDecoder().decode(hexToBytes(hex));
const displayOrder = (hex: string) => bytesToHex(hexToBytes(hex).reverse());

describe('official test vectors', () => {
  test('hash to curve and Sinsemilla', () => {
    for (const { domain, msg, point } of vectors('orchard_group_hash')) {
      const hashed = groupHash(ascii(domain), hexToBytes(msg));
      expect(bytesToHex(encodePoint(hashed))).toBe(point);
      expect(decodePoint(hexToBytes(point))!.equals(hashed)).toBe(true);
    }
    for (const { domain, msg, point } of vectors('orchard_sinsemilla')) {
      const bits: number[] = typeof msg === 'string' ? [...hexToBytes(msg)] : msg;
      const message = packBits(...bits.map((bit): [bigint, number] => [BigInt(bit), 1]));
      expect(bytesToHex(encodePoint(sinsemillaHashToPoint(ascii(domain), message)!))).toBe(point);
    }
  });

  test('Orchard keys, addresses and note commitments', () => {
    for (const v of vectors('orchard_key_components')) {
      const raw = hexToBytes(v.ak + v.nk + v.rivk);
      const external = parseOrchardFvk(raw, 'external');
      const internal = parseOrchardFvk(raw, 'internal');
      expect(bytesToHex(orchardOvk(external))).toBe(v.ovk);
      expect(bytesToHex(orchardOvk(internal))).toBe(v.internal_ovk);
      expect(bytesToHex(numberToBytesLE(orchardIvk(external), 32))).toBe(v.ivk);
      expect(bytesToHex(numberToBytesLE(orchardIvk(internal), 32))).toBe(v.internal_ivk);
      const address = receiverFor(orchardIvk(external), hexToBytes(v.default_d));
      expect(bytesToHex(address)).toBe(v.default_d + v.default_pk_d);
      const gD = encodePoint(diversifyHash(hexToBytes(v.default_d)));
      const [rho, rseed] = [hexToBytes(v.note_rho), hexToBytes(v.note_rseed)];
      const cmx = noteCommitment('orchard', gD, address.subarray(11), BigInt(v.note_v), rho, rseed);
      expect(bytesToHex(cmx!)).toBe(v.note_cmx);
    }
  });

  test('Sapling and transparent outgoing viewing keys', () => {
    for (const v of vectors('sapling_zip32')) {
      expect(saplingOvks(hexToBytes(v.ak + v.nk + v.ovk + v.dk)).map(bytesToHex)).toEqual([v.ovk, v.internal_ovk]);
    }
    for (const v of vectors('zip_0316')) {
      expect(transparentOvks(hexToBytes(v.c + v.pk)).map(bytesToHex)).toEqual([v.external_ovk, v.internal_ovk]);
    }
  });

  test('unified addresses and viewing keys, ZIP 316 revisions 0 and 2', () => {
    const bytesOrNone = (hex: string | null) => (hex ? hexToBytes(hex) : undefined);
    for (const v of [...vectors('unified_address'), ...vectors('unified_address_r2')]) {
      const { items } = decodeUnified(v.unified_addr);
      expect(items.get(Typecode.Sapling)).toEqual(bytesOrNone(v.sapling_raw_addr));
      expect(items.get(Typecode.Orchard)).toEqual(bytesOrNone(v.orchard_raw_addr));
      if (v.orchard_raw_addr) expect(orchardReceiver(v.unified_addr)).toEqual(hexToBytes(v.orchard_raw_addr));
    }
    for (const v of [...vectors('unified_full_viewing_keys'), ...vectors('unified_viewing_keys_r2')]) {
      expect(decodeUnified(v.unified_fvk).items.get(Typecode.Orchard)).toEqual(bytesOrNone(v.orchard_fvk_bytes));
    }
    for (const v of vectors('unified_viewing_keys_r2').filter((row) => row.orchard_ivk_bytes)) {
      const ivk = v.orchard_ivk_bytes.slice(64); // the first half is dk
      expect(bytesToHex(numberToBytesLE(incomingKey(v.unified_fvk), 32))).toBe(ivk);
      expect(bytesToHex(numberToBytesLE(incomingKey(v.unified_ivk), 32))).toBe(ivk);
    }
  });

  test('transaction ids of v5 (ZIP 244), v6 (ZIP 229) and v7 (ZIP 248) transactions', () => {
    for (const v of [...vectors('zip_0244'), ...vectors('ironwood_v6_tx_hash'), ...vectors('zip_0248_tx')]) {
      expect(transactionId(parseTransaction(hexToBytes(v.tx)))).toBe(displayOrder(v.txid));
    }
  });

  test('Orchard note encryption', () => {
    for (const v of vectors('orchard_note_encryption')) {
      const raw = serialize('orchard', [
        {
          cvNet: hexToBytes(v.cv_net),
          nullifier: hexToBytes(v.rho),
          rk: new Uint8Array(32),
          cmx: hexToBytes(v.cmx),
          ephemeralKey: hexToBytes(v.ephemeral_key),
          encCiphertext: hexToBytes(v.c_enc),
          outCiphertext: hexToBytes(v.c_out),
        },
      ]);
      const output = { txid: transactionId(parseTransaction(raw)), pool: 'orchard', actionIndex: 0 } as const;
      const recipient = hexToBytes(v.default_d + v.default_pk_d);
      const expected = { ok: true, output: { recipient, value: BigInt(v.v), memo: hexToBytes(v.memo) } };
      expect(verifyDisclosure({ ...output, ock: v.ock }, raw, recipient)).toEqual(expected);
      expect(verifyDisclosure({ ...output, esk: v.esk }, raw, recipient)).toEqual(expected);
    }
  });
});

test('Ironwood note encryption matches the Rust orchard crate', () => {
  // No official Ironwood vector exists yet. This one was made with orchard 0.15.4 and published in
  // https://github.com/keepkey/keepkey-firmware (unittests/firmware/zcash_note_vectors.h at 4f94a63b).
  // Its recipient, value, rseed and memo are those of the first official Orchard vector. Comparing the
  // Poly1305 tag is enough to compare the ciphertext, because the tag covers every byte of it.
  const v = vectors('orchard_note_encryption')[0]!;
  const action = createAction({
    ovk: hexToBytes(v.ovk),
    recipient: hexToBytes(v.default_d + v.default_pk_d),
    value: BigInt(v.v),
    memo: hexToBytes(v.memo),
    rseed: hexToBytes(v.rseed),
    nullifier: hexToBytes('c596fbd32ebbcbadae60d285c7d75fa836f9d2fa86100ab858ea2de1f11c8306'),
  });
  expect(bytesToHex(action.ephemeralKey)).toBe('addb47b6ac5dfc16558923d3a8f376095c695c047c4e3266ae676987f7e31381');
  expect(bytesToHex(action.cmx)).toBe('07a8d0edab5130bcdb265d8efed333514c2c9b180df70ba3963ca8fc1166bd14');
  expect(bytesToHex(action.encCiphertext.subarray(-16))).toBe('a197dd4326a43baa347044f2bdb49861');
});

test('a memo has one text only, whoever reads it', () => {
  // The wallet library keeps a byte order mark, so such a memo is no record. A proof must agree,
  // or a supplier could seal a version that only the own receipt shows.
  expect(memoText(textMemo('\uFEFFQP1.B.1'))).toBe('\uFEFFQP1.B.1');
  expect(memoText(textMemo('QP1.B.1'))).toBe('QP1.B.1');
  expect(memoText(new Uint8Array(512).fill(0xf6, 0, 1))).toBeNull();
});

describe('one disclosed output', () => {
  // Two unrelated wallets from the official vectors: a supplier and a buyer.
  const [supplier, buyer] = vectors('unified_full_viewing_keys')
    .filter((v) => v.orchard_fvk_bytes)
    .map((v) => v.unified_fvk) as [string, string];
  const ovk = orchardOvk(parseOrchardFvk(decodeUnified(supplier).items.get(Typecode.Orchard)!, 'external'));
  const roundAddress = receiverFor(incomingKey(buyer), utf8ToBytes('round-00001'));
  const otherAddress = receiverFor(incomingKey(buyer), utf8ToBytes('round-00002'));
  const bid = { ovk, recipient: roundAddress, value: 10_000n, memo: textMemo('sealed bid'), ...randomness(1) };

  const unrelated = createAction({ ...bid, ...randomness(2), ovk: new Uint8Array(32), recipient: otherAddress });
  const raw = serialize('ironwood', [unrelated, createAction(bid)]);
  const byOck = findSentOutputs(raw, supplier)[0]!.disclosure as OutputDisclosure & { ock: string };
  const byEsk = findReceivedOutputs(raw, buyer)[1]!.disclosure as OutputDisclosure & { esk: string };

  const outcome = (disclosure: unknown, bytes = raw, address = roundAddress) => {
    const result = verifyDisclosure(disclosure as OutputDisclosure, bytes, address);
    return result.ok ? memoText(result.output.memo) : result.reason;
  };

  test('sender and recipient can both issue a receipt that a third party verifies', () => {
    expect(findSentOutputs(raw, supplier)).toHaveLength(1);
    expect(byOck).toMatchObject({ pool: 'ironwood', actionIndex: 1, txid: transactionId(parseTransaction(raw)) });
    expect(byEsk).toMatchObject({ pool: 'ironwood', actionIndex: 1 });
    expect(outcome(byOck)).toBe('sealed bid');
    expect(outcome(byEsk)).toBe('sealed bid');
    expect(findSentOutputs(raw, buyer)).toEqual([]);
    expect(findReceivedOutputs(raw, supplier)).toEqual([]);
  });

  test('a version 7 transaction proves a payment in the same way', () => {
    const bytes = serializeVersion7([unrelated, createAction(bid)]);
    const [first, second] = findReceivedOutputs(bytes, buyer);
    expect(second!.disclosure).toMatchObject({ pool: 'ironwood', actionIndex: 1 });
    expect(outcome(second!.disclosure, bytes)).toBe('sealed bid');
    expect(outcome(first!.disclosure, bytes)).toBe('note-ciphertext-not-opened');
    expect(outcome(second!.disclosure)).toBe('txid-mismatch');
    // Without the rules of a new kind of bundle nobody can compute the id, so nothing is claimed.
    expect(outcome(second!.disclosure, serializeVersion7([createAction(bid)], 9))).toBe('unsupported-transaction');
  });

  test('rejects a wrong key, address, action, pool or transaction', () => {
    expect(outcome({ ...byOck, ock: flipHex(byOck.ock) })).toBe('outgoing-ciphertext-not-opened');
    expect(outcome({ ...byEsk, esk: flipHex(byEsk.esk) })).toBe('note-ciphertext-not-opened');
    expect(outcome(byOck, raw, otherAddress)).toBe('wrong-recipient');
    expect(outcome(byEsk, raw, otherAddress)).toBe('note-ciphertext-not-opened');
    expect(outcome(byEsk, raw, flip(roundAddress))).toBe('wrong-recipient');
    expect(outcome({ ...byOck, actionIndex: 0 })).toBe('outgoing-ciphertext-not-opened');
    expect(outcome({ ...byEsk, actionIndex: 0 })).toBe('note-ciphertext-not-opened');
    expect(outcome({ ...byOck, actionIndex: 2 })).toBe('no-such-action');
    expect(outcome({ ...byOck, pool: 'orchard' })).toBe('no-such-action');
    expect(outcome({ ...byOck, txid: flipHex(byOck.txid) })).toBe('txid-mismatch');
    expect(outcome(byOck, raw.subarray(0, -1))).toBe('unsupported-transaction');
  });

  test('rejects malformed receipts instead of throwing', () => {
    const { ock: _, ...noKey } = byOck;
    for (const damage of [{ ock: 'zz' }, { ock: null }, { pool: 'version' }, { actionIndex: 'length' }]) {
      expect(outcome({ ...byOck, ...damage })).toBe('malformed-disclosure');
    }
    expect(outcome(noKey)).toBe('malformed-disclosure');
  });

  test('rejects tampered bytes, even under their own new txid', () => {
    const action = parseTransaction(raw).ironwood!.actions[1]!;
    const reasons = {
      encCiphertext: 'note-ciphertext-not-opened',
      outCiphertext: 'outgoing-ciphertext-not-opened',
      ephemeralKey: 'note-ciphertext-not-opened',
      nullifier: 'inconsistent-ephemeral-key',
      cmx: 'commitment-mismatch',
    } as const;
    for (const [field, reason] of Object.entries(reasons) as [keyof typeof reasons, string][]) {
      const tampered = flip(raw, action[field].byteOffset - raw.byteOffset);
      expect(outcome(byOck, tampered)).toBe('txid-mismatch');
      expect(outcome({ ...byOck, txid: transactionId(parseTransaction(tampered)) }, tampered)).toBe(reason);
    }
  });

  test("rejects outputs that the recipient's own wallet would discard", () => {
    const dishonest: [string, Partial<NoteOptions>][] = [
      // The published ephemeral key is unrelated, so the buyer cannot even decrypt the bid.
      ['inconsistent-ephemeral-key', { ephemeralKey: encodePoint(groupHash('test', utf8ToBytes('unrelated'))) }],
      // The buyer can decrypt the bid, but esk was not derived from the note.
      ['inconsistent-ephemeral-key', { esk: 12345n }],
      // The buyer can decrypt the bid, but the transaction commits to some other note.
      ['commitment-mismatch', { cmx: createAction({ ...bid, value: 1n }).cmx }],
      // An Orchard note inside the Ironwood bundle.
      ['wrong-note-version', { pool: 'orchard' }],
    ];
    for (const [reason, options] of dishonest) {
      const action = createAction({ ...bid, ...options });
      const bytes = serialize('ironwood', [action]);
      const ock = bytesToHex(outgoingCipherKey(ovk, action));
      const disclosure = { txid: transactionId(parseTransaction(bytes)), pool: 'ironwood', actionIndex: 0, ock };
      expect(outcome(disclosure, bytes)).toBe(reason);
      expect(findSentOutputs(bytes, supplier)).toEqual([]);
      expect(findReceivedOutputs(bytes, buyer)).toEqual([]);
    }
  });
});

// --- Helpers that play the part of a wallet -------------------------------------------------------

interface NoteOptions {
  ovk: Uint8Array;
  recipient: Uint8Array;
  value: bigint;
  memo: Uint8Array;
  nullifier: Uint8Array;
  rseed: Uint8Array;
  // Only for wallets that misbehave:
  pool?: Pool;
  esk?: bigint;
  ephemeralKey?: Uint8Array;
  cmx?: Uint8Array;
}

/** Creates and encrypts a note as §4.7.3 and §4.20.1 describe. */
function createAction(options: NoteOptions): Action {
  const { ovk, recipient, value, memo, nullifier, rseed, pool = 'ironwood' } = options;
  const diversifier = recipient.subarray(0, 11);
  const pkD = recipient.subarray(11);
  const gD = diversifyHash(diversifier);
  const esk = options.esk ?? deriveEsk(rseed, nullifier);
  const ephemeralKey = options.ephemeralKey ?? encodePoint(gD.multiply(esk));
  const sharedSecret = encodePoint(decodePoint(pkD)!.multiply(esk));
  const leadByte = Uint8Array.of(pool === 'orchard' ? 2 : 3);
  const plaintext = concatBytes(leadByte, diversifier, numberToBytesLE(value, 8), rseed, memo);
  const action: Action = {
    cvNet: new Uint8Array(32),
    nullifier,
    rk: new Uint8Array(32),
    cmx: options.cmx ?? noteCommitment(pool, encodePoint(gD), pkD, value, nullifier, rseed)!,
    ephemeralKey,
    encCiphertext: encrypt(blake2bPersonal('Zcash_OrchardKDF', 32, sharedSecret, ephemeralKey), plaintext),
    outCiphertext: new Uint8Array(),
  };
  action.outCiphertext = encrypt(outgoingCipherKey(ovk, action), concatBytes(pkD, numberToBytesLE(esk, 32)));
  return action;
}

/** Repeatable stand-ins for the two random values of a note. */
function randomness(seed: number): { nullifier: Uint8Array; rseed: Uint8Array } {
  const nullifier = numberToBytesLE(extractX(groupHash('test', u32le(seed))), 32);
  return { nullifier, rseed: new Uint8Array(32).fill(seed) };
}

function textMemo(text: string): Uint8Array {
  const memo = new Uint8Array(512);
  memo.set(utf8ToBytes(text));
  return memo;
}

function encrypt(key: Uint8Array, plaintext: Uint8Array): Uint8Array {
  return chacha20poly1305(key, new Uint8Array(12)).encrypt(plaintext);
}

function outgoingCipherKey(ovk: Uint8Array, action: Action): Uint8Array {
  return blake2bPersonal('Zcash_Orchardock', 32, ovk, action.cvNet, action.cmx, action.ephemeralKey);
}

/** A v6 transaction with one shielded bundle. The proof and the signatures are zeros. */
function serialize(pool: Pool, actions: Action[]): Uint8Array {
  const header = concatBytes(u32le(0x80000006), u32le(0xd884b698), u32le(0x42e13092), u32le(0), u32le(0));
  const n = actions.length;
  const bundle = concatBytes(
    Uint8Array.of(n),
    ...actions.flatMap((a) => [a.cvNet, a.nullifier, a.rk, a.cmx, a.ephemeralKey, a.encCiphertext, a.outCiphertext]),
    new Uint8Array(1 + 8 + 32), // flags, value balance, anchor
    Uint8Array.of(0xfd, ...numberToBytesLE(2720 + 2272 * n, 2)),
    new Uint8Array(2720 + 2272 * n + 64 * n + 64),
  );
  const none = Uint8Array.of(0);
  // Transparent inputs and outputs, Sapling spends and outputs, then Orchard and Ironwood.
  return concatBytes(header, new Uint8Array(4), ...(pool === 'orchard' ? [bundle, none] : [none, bundle]));
}

/** The same in version 7, which puts each bundle into a map. `type` 4 is Ironwood. */
function serializeVersion7(actions: Action[], type = 4): Uint8Array {
  const entry = (data: Uint8Array) =>
    concatBytes(Uint8Array.of(1, type, 0, 0xfd), numberToBytesLE(data.length, 2), data);
  const effects = concatBytes(
    Uint8Array.of(actions.length),
    ...actions.flatMap((a) => [a.cvNet, a.nullifier, a.rk, a.cmx, a.ephemeralKey, a.encCiphertext, a.outCiphertext]),
    Uint8Array.of(3), // flags
  );
  return concatBytes(
    u32le(0x80000007),
    u32le(0x8787a320),
    u32le(0x42e13092),
    u32le(0),
    Uint8Array.of(0), // no balances
    entry(effects),
    entry(new Uint8Array(300)), // proofs and signatures
  );
}

function flip(bytes: Uint8Array, at = 0): Uint8Array {
  const copy = bytes.slice();
  copy[at]! ^= 1;
  return copy;
}

function flipHex(hex: string): string {
  return bytesToHex(flip(hexToBytes(hex)));
}
