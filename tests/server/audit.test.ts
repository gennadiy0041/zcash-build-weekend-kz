import { defineNetwork } from '@zcashlabs/zcash.js';
import type { LightClient } from '@zcashlabs/zcash.js';
import { describe, expect, it } from 'vitest';
import { opensAddress } from '../../src/server/chain/audit.ts';
import { addressOfViewingKey } from '../../src/server/chain/wallets.ts';
import { otherAddress, registry } from '../support/test-server.ts';

const network = await defineNetwork('testnet');
const light = { network } as LightClient;
const [round, stranger] = registry.rounds.map(({ ufvk }) => ufvk) as [string, string];

describe('the audit key in a receipt', () => {
  it('counts only when it belongs to the sealed address of the round', async () => {
    const address = await addressOfViewingKey(network, round);
    expect(await opensAddress(light, round, address)).toBe(true);
    // A supplier could copy convenient records to an account of his own and hand over that key.
    expect(await opensAddress(light, stranger, address)).toBe(false);
    // The key also reads this address, but the records of the round do not arrive there.
    expect(await opensAddress(light, round, await otherAddress(round))).toBe(false);
    expect(await opensAddress(light, 'uviewtest1nonsense', address)).toBe(false);
  });
});
