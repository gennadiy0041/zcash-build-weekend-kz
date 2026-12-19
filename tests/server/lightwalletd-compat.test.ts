import { describe, expect, it } from 'vitest';
import { aliasProtocolVersion } from '../../src/server/chain/lightwalletd-compat.ts';

const text = (field: number, value: string): number[] => {
  const bytes = new TextEncoder().encode(value);
  const tag = field * 8 + 2;
  return [...(tag > 127 ? [(tag & 127) | 128, tag >> 7] : [tag]), bytes.length, ...bytes];
};
const number = (field: number, ...varint: number[]): number[] => {
  const tag = field * 8;
  return [...(tag > 127 ? [(tag & 127) | 128, tag >> 7] : [tag]), ...varint];
};
const message = (revision: string): Uint8Array =>
  Uint8Array.from([
    ...text(1, 'v0.7.0'),
    ...number(3, 1),
    ...text(4, 'test'),
    ...number(7, 0xb1, 0xd0, 0xa2, 0x02),
    ...text(18, revision),
    ...number(19, 1),
  ]);

describe('light wallet protocol alias', () => {
  it('rewrites only the protocol revision field', () => {
    expect(aliasProtocolVersion(message('v0.7.0'))).toEqual(message('v0.6.0'));
  });

  it('leaves revisions without an alias untouched', () => {
    expect(aliasProtocolVersion(message('v0.6.0'))).toEqual(message('v0.6.0'));
    expect(aliasProtocolVersion(message('v0.9.0'))).toEqual(message('v0.9.0'));
  });

  it('refuses malformed messages instead of guessing', () => {
    expect(() => aliasProtocolVersion(Uint8Array.from([0x92, 0x01, 0x20, 0x76]))).toThrow('Truncated');
    expect(() => aliasProtocolVersion(Uint8Array.from([0x80]))).toThrow('Truncated');
    expect(() => aliasProtocolVersion(Uint8Array.from([0x0d, 0, 0, 0, 0]))).toThrow('wire type');
  });
});
