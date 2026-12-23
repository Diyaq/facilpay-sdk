const FIAT_DECIMALS = 2;
const DECIMAL_AMOUNT = /^([+-]?)(\d*)(?:\.(\d*))?$/;

function normalizeCurrency(currency: string): string {
  if (typeof currency !== 'string' || currency.trim() === '') {
    throw new TypeError('currency must be a non-empty currency or asset code');
  }
  return currency.trim().toUpperCase();
}

function getDecimals(currency: string): number {
  const code = normalizeCurrency(currency);
  return code === 'USDC' || code === 'XLM' ? 7 : FIAT_DECIMALS;
}

/**
 * Convert a decimal amount to minor units without using floating-point math.
 *
 * Values with more fractional digits than the currency supports are rounded
 * half away from zero. USDC and XLM use 7 decimals; other currencies use 2.
 *
 * @param amount - Decimal amount, such as `"12.34"`.
 * @param currency - Currency or asset code, such as `"USD"` or `"USDC"`.
 * @returns The rounded amount in minor units.
 * @throws {TypeError} If the amount is not a plain decimal string.
 */
export function toMinorUnits(amount: string, currency: string): bigint {
  if (typeof amount !== 'string') {
    throw new TypeError('amount must be a decimal string');
  }

  const value = amount.trim();
  const match = DECIMAL_AMOUNT.exec(value);
  if (!match || ((match[2] ?? '') === '' && (match[3] ?? '') === '')) {
    throw new TypeError(`Invalid decimal amount: ${amount}`);
  }

  const decimals = getDecimals(currency);
  const scale = 10n ** BigInt(decimals);
  const wholePart = match[2] || '0';
  const fractionalPart = match[3] ?? '';
  const keptFraction = fractionalPart.slice(0, decimals).padEnd(decimals, '0');
  let minorUnits = BigInt(wholePart) * scale + BigInt(keptFraction || '0');

  if (fractionalPart.length > decimals && fractionalPart.charAt(decimals) >= '5') {
    minorUnits += 1n;
  }

  return match[1] === '-' ? -minorUnits : minorUnits;
}

/**
 * Convert minor units to a fixed-precision decimal string.
 *
 * @param amount - Amount in minor units.
 * @param currency - Currency or asset code, such as `"USD"` or `"USDC"`.
 * @returns A decimal string with the currency's full precision.
 */
export function fromMinorUnits(amount: bigint, currency: string): string {
  if (typeof amount !== 'bigint') {
    throw new TypeError('amount must be a bigint in minor units');
  }

  const decimals = getDecimals(currency);
  const scale = 10n ** BigInt(decimals);
  const negative = amount < 0n;
  const absolute = negative ? -amount : amount;
  const wholePart = absolute / scale;
  const sign = negative ? '-' : '';

  if (decimals === 0) {
    return `${sign}${wholePart}`;
  }

  const fractionalPart = (absolute % scale).toString().padStart(decimals, '0');
  return `${sign}${wholePart}.${fractionalPart}`;
}

/**
 * Format a decimal amount as a localized currency string without converting
 * the amount through a floating-point number.
 *
 * USDC is formatted using a localized currency-code position because it is a
 * four-letter asset code and therefore is not accepted by Intl's currency
 * option. Other codes are passed directly to `Intl.NumberFormat`.
 *
 * @param amount - Decimal amount, such as `"1234.50"`.
 * @param currency - Currency or asset code, such as `"USD"` or `"USDC"`.
 * @param locale - BCP 47 locale; defaults to the runtime's locale.
 */
export function formatAmount(amount: string, currency: string, locale?: string): string {
  const code = normalizeCurrency(currency);
  const decimals = getDecimals(code);
  const minorUnits = toMinorUnits(amount, code);
  const negative = minorUnits < 0n;
  const absolute = negative ? -minorUnits : minorUnits;
  const scale = 10n ** BigInt(decimals);
  const wholePart = absolute / scale;
  const fractionalPart = decimals > 0 ? (absolute % scale).toString().padStart(decimals, '0') : '';
  const intlCurrency = code === 'USDC' ? 'USD' : code;

  const formatter = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: intlCurrency,
    currencyDisplay: code === 'USDC' || code === 'XLM' ? 'code' : 'symbol',
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  const formatValue = negative ? (wholePart === 0n ? -1n : -wholePart) : wholePart;
  const zeroInteger =
    negative && wholePart === 0n
      ? formatter.formatToParts(0n).find((part) => part.type === 'integer')?.value
      : undefined;
  const localizedFraction = localizeDigits(fractionalPart, locale);

  return formatter
    .formatToParts(formatValue)
    .map((part) => {
      if (part.type === 'integer' && zeroInteger !== undefined) {
        return zeroInteger;
      }
      if (part.type === 'fraction') {
        return localizedFraction;
      }
      if (part.type === 'currency' && code === 'USDC') {
        return code;
      }
      return part.value;
    })
    .join('');
}

function localizeDigits(digits: string, locale?: string): string {
  if (digits === '') {
    return digits;
  }
  const formatter = new Intl.NumberFormat(locale, {
    useGrouping: false,
    maximumFractionDigits: 0,
  });
  return Array.from(digits, (digit) => formatter.format(BigInt(digit))).join('');
}
