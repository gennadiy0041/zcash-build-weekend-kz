import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { randomBytes, utf8 } from '../../src/protocol/bytes.ts';
import {
  decrypt,
  decryptJson,
  encrypt,
  encryptJson,
  openAsBuyer,
  pack,
  sealingPublicKey,
  sealToBuyer,
  unpack,
} from '../../src/protocol/envelope.ts';
import {
  invitationKeys,
  newSecret,
  supplierKeys,
  tokenHash,
  workspaceKeys,
  fingerprint,
} from '../../src/protocol/keys.ts';

const secretText = new Uint8Array(utf8('Total price: $15,000'));

describe('symmetric encryption', () => {
  it('returns the plaintext only for the same key and context', async () => {
    const key = randomBytes(32);
    const sealed = await encrypt(key, secretText, 'round-package');
    expect(await decrypt(key, sealed, 'round-package')).toEqual(secretText);
    await expect(decrypt(randomBytes(32), sealed, 'round-package')).rejects.toThrow();
    await expect(decrypt(key, sealed, 'another-context')).rejects.toThrow();
  });

  it('detects a changed byte anywhere', async () => {
    const key = randomBytes(32);
    const sealed = await encrypt(key, secretText, 'x');
    for (const position of [0, 12, sealed.length - 1]) {
      const damaged = sealed.slice();
      damaged[position]! ^= 1;
      await expect(decrypt(key, damaged, 'x')).rejects.toThrow();
    }
  });

  it('never repeats a ciphertext', async () => {
    const key = randomBytes(32);
    const [a, b] = [await encryptJson(key, { price: 15_000 }, 'x'), await encryptJson(key, { price: 15_000 }, 'x')];
    expect(a).not.toBe(b);
    expect(await decryptJson(key, a, 'x', z.object({ price: z.number() }))).toEqual({ price: 15_000 });
  });
});

describe('opened bids', () => {
  it('can be read by the buyer key only', async () => {
    const buyer = randomBytes(32);
    const publicKey = await sealingPublicKey(buyer);
    const sealed = await sealToBuyer(publicKey, secretText, 'reveal');
    expect(await openAsBuyer(buyer, sealed, 'reveal')).toEqual(secretText);
    await expect(openAsBuyer(randomBytes(32), sealed, 'reveal')).rejects.toThrow();
    await expect(openAsBuyer(buyer, sealed, 'other')).rejects.toThrow();
    expect(await sealingPublicKey(buyer)).toBe(publicKey);
  });
});

describe('package', () => {
  const header = z.object({ note: z.string() });
  const content = {
    header: { note: 'hello' },
    files: [
      { name: 'a.txt', bytes: new Uint8Array(utf8('first')) },
      { name: 'empty.bin', bytes: new Uint8Array(0) },
      { name: 'b.bin', bytes: randomBytes(1_000) },
    ],
  };

  it('round trips files of any size', () => {
    expect(unpack(pack(content), header)).toEqual(content);
  });

  it('refuses truncated, padded or foreign data', () => {
    const packed = pack(content);
    expect(() => unpack(packed.subarray(0, packed.length - 1), header)).toThrow('damaged');
    expect(() => unpack(new Uint8Array([...packed, 0]), header)).toThrow('damaged');
    expect(() => unpack(new Uint8Array(utf8('not a package at all')), header)).toThrow('damaged');
    expect(() => unpack(new Uint8Array(3), header)).toThrow('damaged');
  });
});

describe('keys', () => {
  it('separates every purpose', () => {
    const secret = newSecret();
    const workspace = workspaceKeys(secret);
    const invitation = invitationKeys(secret);
    const supplier = supplierKeys(secret);
    const all = [
      workspace.accessToken,
      invitation.accessToken,
      Buffer.from(workspace.storageKey).toString('base64url'),
      Buffer.from(workspace.sealingSeed).toString('base64url'),
      Buffer.from(invitation.packageKey).toString('base64url'),
      Buffer.from(supplier.signing.secretKey).toString('base64url'),
    ];
    expect(new Set(all).size).toBe(all.length);
    expect(workspaceKeys(secret).accessToken).toBe(workspace.accessToken);
  });

  it('makes short fingerprints and one-way token hashes', () => {
    const { signing } = supplierKeys(newSecret());
    expect(fingerprint(signing.publicKey)).toMatch(/^([0-9A-F]{4} ){3}[0-9A-F]{4}$/);
    expect(tokenHash('token')).toMatch(/^[0-9a-f]{64}$/);
  });
});
