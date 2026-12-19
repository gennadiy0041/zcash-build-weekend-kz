import { describe, expect, it } from 'vitest';
import { formatAmount, paymentUri } from '../../src/protocol/zip321.ts';

describe('ZIP 321 payment links', () => {
  it('produces the example from the specification', () => {
    expect(
      paymentUri({
        address: 'ztestsapling10yy2ex5dcqkclhc7z7yrnjq2z6feyjad56ptwlfgmy77dmaqqrl9gyhprdx59qgmsnyfska2kez',
        amount: 100_000_000n,
        memo: 'This is a simple memo.',
        message: 'Thank you for your purchase',
      }),
    ).toBe(
      'zcash:ztestsapling10yy2ex5dcqkclhc7z7yrnjq2z6feyjad56ptwlfgmy77dmaqqrl9gyhprdx59qgmsnyfska2kez?amount=1&memo=VGhpcyBpcyBhIHNpbXBsZSBtZW1vLg&message=Thank%20you%20for%20your%20purchase',
    );
  });

  it('writes exact decimal amounts', () => {
    expect(formatAmount(0n)).toBe('0');
    expect(formatAmount(1n)).toBe('0.00000001');
    expect(formatAmount(1_000n)).toBe('0.00001');
    expect(formatAmount(123_450_000_000n)).toBe('1234.5');
    expect(() => formatAmount(-1n)).toThrow();
  });

  it('refuses memos that do not fit and addresses that could inject parameters', () => {
    expect(() => paymentUri({ address: 'utest1a', amount: 1n, memo: 'x'.repeat(513) })).toThrow('512');
    expect(() => paymentUri({ address: 'utest1a&amount=9', amount: 1n })).toThrow('address');
  });
});
