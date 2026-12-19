import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Keystore } from '../../src/server/keystore.ts';

const seed = { network: 'testnet' as const, phrase: 'test phrase', birthday: 10, createdAt: '2026-12-19T00:00:00Z' };
const registry = {
  network: 'testnet' as const,
  birthday: 10,
  createdAt: '2026-12-19T00:00:00Z',
  billing: 'uviewtest1billing',
  rounds: [{ index: 1, ufvk: 'uviewtest1round' }],
};

let directory: string;
let keystore: Keystore;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'qalyp-keystore-'));
  keystore = new Keystore(directory);
});
afterEach(() => rm(directory, { recursive: true, force: true }));

describe('key files', () => {
  it('reports what exists', async () => {
    expect([keystore.hasRegistry(), keystore.hasRegistrySeed(), keystore.hasWallet('relay')]).toEqual([
      false,
      false,
      false,
    ]);
    await keystore.writeRegistry(registry);
    await keystore.createRegistrySeed(seed);
    await keystore.createWallet('relay', seed);
    expect([keystore.hasRegistry(), keystore.hasRegistrySeed(), keystore.hasWallet('relay')]).toEqual([
      true,
      true,
      true,
    ]);
    expect(await keystore.readRegistry()).toEqual(registry);
    expect(await keystore.readWallet('relay')).toEqual(seed);
  });

  it('remembers used accounts next to the keys, not in the database', () => {
    const ledger = keystore.openLedger();
    expect(ledger.isUsed(3)).toBe(false);
    ledger.markUsed(3);
    ledger.markUsed(5);
    const again = new Keystore(directory).openLedger();
    expect([3, 4, 5].map((index) => again.isUsed(index))).toEqual([true, false, true]);
  });

  it('never overwrites a seed', async () => {
    await keystore.createWallet('relay', seed);
    await keystore.createRegistrySeed(seed);
    await expect(keystore.createWallet('relay', { ...seed, phrase: 'other' })).rejects.toThrow('already exists');
    await expect(keystore.createRegistrySeed({ ...seed, phrase: 'other' })).rejects.toThrow('already exists');
    expect((await keystore.readWallet('relay')).phrase).toBe('test phrase');
  });

  it('keeps spending keys out of the file that the server reads', async () => {
    await keystore.createRegistrySeed(seed);
    await keystore.writeRegistry(registry);
    expect(await readFile(keystore.registryPath, 'utf8')).not.toContain('phrase');
    expect(keystore.registrySeedPath).toContain('offline');
  });

  it('refuses names that could leave the directory', () => {
    for (const name of ['../relay', 'a/b', 'Relay', '', '.', 'a'.repeat(40)]) {
      expect(() => keystore.walletPath(name)).toThrow('Invalid wallet name');
    }
  });

  it('refuses a damaged file', async () => {
    await keystore.writeRegistry(registry);
    await writeFile(keystore.registryPath, JSON.stringify({ ...registry, billing: 'a spending key' }));
    await expect(keystore.readRegistry()).rejects.toThrow();
  });
});
