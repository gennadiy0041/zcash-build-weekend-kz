import { defineNetwork } from '@zcashlabs/zcash.js';
import { describe, expect, it } from 'vitest';
import { addressOfViewingKey, deriveViewingKeys } from '../../src/server/chain/wallets.ts';

/** The public BIP 39 test phrase. Nobody may ever use it for funds. */
const PUBLIC_TEST_PHRASE = `${'abandon '.repeat(23)}art`;

describe('round accounts', async () => {
  const network = await defineNetwork('testnet');
  const keys = await deriveViewingKeys(network, PUBLIC_TEST_PHRASE, [0, 1, 2]);

  it('gives every round its own viewing key', () => {
    expect(new Set(keys).size).toBe(3);
    expect(keys.every((key) => key.startsWith('uviewtest1'))).toBe(true);
  });

  it('derives the same keys again from the same phrase', async () => {
    expect(await deriveViewingKeys(network, PUBLIC_TEST_PHRASE, [1])).toEqual([keys[1]]);
  });

  it('derives the record address from the viewing key alone', async () => {
    const addresses = await Promise.all(keys.map((key) => addressOfViewingKey(network, key)));
    expect(new Set(addresses).size).toBe(3);
    expect(addresses.every((address) => /^utest1[a-z0-9]+$/.test(address))).toBe(true);
    expect(await addressOfViewingKey(network, keys[1]!)).toBe(addresses[1]);
  });

  it('refuses something that is not a viewing key', async () => {
    await expect(addressOfViewingKey(network, 'uviewtest1notakey')).rejects.toThrow();
  });
});
