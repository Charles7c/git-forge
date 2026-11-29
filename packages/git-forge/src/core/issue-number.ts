import type { Issue } from './types.js';

/** Keeps the native text intact and adds a numeric alias only for safely representable digits. */
export function issueNumberFields(number: string): Pick<Issue, 'number' | 'number_as_number'> {
  if (/^\d+$/.test(number)) {
    const numeric = Number(number);
    if (Number.isSafeInteger(numeric)) {
      return { number, number_as_number: numeric };
    }
  }
  return { number };
}

/** Only exact decimal digits or a positive safe integer; never coerce other JS values. */
export function positiveDecimal(value: unknown): number | undefined {
  const n =
    typeof value === 'string' && value.length > 0 && !/\D/.test(value) ? Number(value) : value;
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : undefined;
}
