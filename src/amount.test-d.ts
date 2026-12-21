import { expectTypeOf } from 'expect-type';
import { formatAmount, fromMinorUnits, toMinorUnits } from './amount';

expectTypeOf(toMinorUnits('0.1', 'USD')).toEqualTypeOf<bigint>();
expectTypeOf(fromMinorUnits(10n, 'USD')).toEqualTypeOf<string>();
expectTypeOf(formatAmount('0.1', 'USD', 'en-US')).toEqualTypeOf<string>();

// These APIs intentionally reject floating-point amounts.
// @ts-expect-error Amount input must be a decimal string.
toMinorUnits(0.1, 'USD');
// @ts-expect-error Minor-unit input must be a bigint.
fromMinorUnits(10, 'USD');
// @ts-expect-error Amount input must be a decimal string.
formatAmount(0.1, 'USD');
