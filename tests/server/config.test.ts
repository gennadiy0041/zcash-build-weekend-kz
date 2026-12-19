import { isAbsolute } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/server/config.ts';

describe('configuration', () => {
  it('works without any settings', () => {
    const config = loadConfig({});
    expect(config).toMatchObject({
      network: 'testnet',
      host: '127.0.0.1',
      port: 8787,
      publicUrl: 'http://localhost:8787',
      billing: true,
      overpay: null,
    });
    expect(isAbsolute(config.dataDir)).toBe(true);
  });

  it('treats empty values as unset, as in a copied .env.example', () => {
    expect(loadConfig({ OVERPAY_TOKEN: '', PORT: '', PUBLIC_URL: '' })).toEqual(loadConfig({}));
  });

  it('refuses mainnet in this release', () => {
    expect(() => loadConfig({ ZCASH_NETWORK: 'mainnet' })).toThrow('ZCASH_NETWORK');
  });

  it('names the setting that is wrong', () => {
    expect(() => loadConfig({ PORT: '99999' })).toThrow('PORT');
    expect(() => loadConfig({ LIGHTWALLETD_URL: 'not a url' })).toThrow('LIGHTWALLETD_URL');
    expect(() => loadConfig({ OVERPAY_MAX_CENTS: '100000' })).toThrow('OVERPAY_MAX_CENTS');
    expect(() => loadConfig({ CLIENT_ADDRESS_HEADER: 'X-Real-IP: 1' })).toThrow('CLIENT_ADDRESS_HEADER');
  });

  it('enables the assistant only with a token', () => {
    const { overpay } = loadConfig({ OVERPAY_TOKEN: ' key ', OVERPAY_MAX_CENTS: '10' });
    expect(overpay).toMatchObject({ token: 'key', maxCents: 10, url: 'https://overpay.com' });
  });

  it('removes a trailing slash from the public address', () => {
    expect(loadConfig({ PUBLIC_URL: 'https://proof.example/' }).publicUrl).toBe('https://proof.example');
  });
});
