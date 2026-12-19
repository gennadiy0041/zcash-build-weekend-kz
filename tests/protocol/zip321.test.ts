import { describe, expect, it } from 'vitest';
import { formatAmount, parsePaymentUri, paymentUri } from '../../src/protocol/zip321.ts';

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

  it('reads its own links again', () => {
    for (const payment of [
      { address: 'utest1a', amount: 10_000n, memo: 'QP1.B.1.x_-.y' },
      { address: 'utest1a', amount: 720_200n },
      { address: 'utest1a', amount: 123_450_000_001n, memo: 'Қазақша' },
    ]) {
      expect(parsePaymentUri(paymentUri({ ...payment, label: 'Qalyp Proof' }))).toEqual(payment);
    }
  });

  it.each([
    ['another scheme', 'bitcoin:utest1a?amount=1'],
    ['no amount', 'zcash:utest1a?label=x'],
    ['a negative amount', 'zcash:utest1a?amount=-1'],
    ['too many decimals', 'zcash:utest1a?amount=0.123456789'],
    ['a second payment', 'zcash:utest1a?amount=1&address.1=utest1b&amount.1=2'],
    ['a required parameter that we do not know', 'zcash:utest1a?amount=1&req-pool=x'],
  ])('refuses a link with %s', (_, link) => {
    expect(() => parsePaymentUri(link)).toThrow();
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
