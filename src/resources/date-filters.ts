import { FacilPayValidationError } from '../core/errors';

export type DateFilter = string | Date;

export function normalizeDateFilter(
  name: string,
  value: Date | string | undefined,
  mode: 'datetime' | 'date' = 'datetime',
): string | undefined {
  if (value === undefined) return undefined;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new FacilPayValidationError(`Invalid date for "${name}"`);
    }
    return mode === 'date' ? value.toISOString().slice(0, 10) : value.toISOString();
  }
  return value;
}
