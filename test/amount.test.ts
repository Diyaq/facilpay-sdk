import { describe, expect, it } from 'vitest';
import { formatAmount, fromMinorUnits, toMinorUnits } from '../src/amount';

describe('toMinorUnits', () => {
  it('converts fiat decimal strings to cents without floating-point arithmetic', () => {
    expect(toMinorUnits('0.1', 'USD') + toMinorUnits('0.2', 'USD')).toBe(30n);
    expect(toMinorUnits('1234.56', 'EUR')).toBe(123456n);
  });

  it.each([
    ['USDC', '1.2345678', 12345678n],
    ['XLM', '1.2345678', 12345678n],
    ['USD', '1.23', 123n],
  ])('uses the expected precision for %s', (currency, amount, expected) => {
    expect(toMinorUnits(amount, currency)).toBe(expected);
  });

  it.each([
    ['1.005', 'USD', 101n],
    ['-1.005', 'USD', -101n],
    ['1.0049', 'USD', 100n],
    ['-1.0049', 'USD', -100n],
    ['1.23456785', 'USDC', 12345679n],
    ['-0.00000005', 'XLM', -1n],
  ])('rounds %s %s half away from zero', (amount, currency, expected) => {
    expect(toMinorUnits(amount, currency)).toBe(expected);
  });

  it('accepts a leading decimal point and an explicit plus sign', () => {
    expect(toMinorUnits('.5', 'USD')).toBe(50n);
    expect(toMinorUnits('+1.', 'USD')).toBe(100n);
  });

  it.each(['', ' ', '.', '-', '1.2.3', '1e3', 'NaN'])(
    'rejects invalid decimal input %j',
    (amount) => {
      expect(() => toMinorUnits(amount, 'USD')).toThrow(TypeError);
    },
  );
});

describe('fromMinorUnits', () => {
  it.each([
    [123456n, 'USD', '1234.56'],
    [12345678n, 'USDC', '1.2345678'],
    [1n, 'XLM', '0.0000001'],
    [-1n, 'USD', '-0.01'],
    [0n, 'USDC', '0.0000000'],
  ])(
    'converts %s minor units of %s to a fixed-precision decimal string',
    (amount, currency, expected) => {
      expect(fromMinorUnits(amount, currency)).toBe(expected);
    },
  );

  it('preserves integer precision for values beyond Number.MAX_SAFE_INTEGER', () => {
    expect(fromMinorUnits(900719925474099301n, 'USD')).toBe('9007199254740993.01');
  });
});

describe('formatAmount', () => {
  it('formats fiat amounts using the requested locale', () => {
    expect(formatAmount('1234.5', 'USD', 'en-US')).toBe('$1,234.50');
    expect(formatAmount('1234.5', 'EUR', 'de-DE')).toBe('1.234,50 €');
  });

  it('formats token amounts with their full asset precision and code', () => {
    expect(formatAmount('1.2', 'XLM', 'en-US')).toBe('XLM 1.2000000');
    expect(formatAmount('1', 'USDC', 'en-US')).toBe('USDC 1.0000000');
  });

  it('keeps large amounts exact and applies the same rounding policy', () => {
    expect(formatAmount('9007199254740993.01', 'USD', 'en-US')).toBe('$9,007,199,254,740,993.01');
    expect(formatAmount('-0.005', 'USD', 'en-US')).toBe('-$0.01');
    expect(formatAmount('-0.004', 'USD', 'en-US')).toBe('$0.00');
  });
});
