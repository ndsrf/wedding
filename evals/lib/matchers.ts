import { isDeepStrictEqual } from 'node:util';
import { matcherSchema, type Matcher } from './types';

function isMatcher(value: unknown): value is Matcher {
  return matcherSchema.safeParse(value).success;
}

/**
 * Compares a value with a matcher. A plain expected value means deep equality,
 * except that matchers may be nested inside its objects and arrays.
 */
export function matches(expected: unknown, actual: unknown): boolean {
  if (isMatcher(expected)) {
    switch (expected.match) {
      case 'exact':
        return isDeepStrictEqual(actual, expected.value);
      case 'subset':
        return (
          typeof actual === 'object' && actual !== null &&
          Object.entries(expected.value).every(([key, value]) => matches(value, (actual as Record<string, unknown>)[key]))
        );
      case 'regex':
        return typeof actual === 'string' && new RegExp(expected.pattern, expected.flags).test(actual);
      case 'oneOf':
        return expected.options.some((option) => matches(option, actual));
      case 'sameItems':
        return Array.isArray(actual) && actual.length === expected.items.length && canPair(expected.items, actual);
      case 'contains':
        return typeof actual === 'string'
          ? actual.includes(expected.text)
          : typeof actual === 'object' && actual !== null && Object.values(actual).some((v) => matches(expected, v));
      case 'absent':
        return actual === undefined;
    }
  }
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length && expected.every((e, i) => matches(e, actual[i]));
  }
  if (typeof expected === 'object' && expected !== null && Object.getPrototypeOf(expected) === Object.prototype) {
    if (typeof actual !== 'object' || actual === null || Array.isArray(actual)) return false;
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
    return [...keys].every((key) =>
      matches((expected as Record<string, unknown>)[key], (actual as Record<string, unknown>)[key]),
    );
  }
  return isDeepStrictEqual(actual, expected);
}

/** Whether every expected item can be paired with a different actual one. */
function canPair(expected: unknown[], actual: unknown[]): boolean {
  if (expected.length === 0) return true;
  const [first, ...rest] = expected;
  return actual.some((item, i) => matches(first, item) && canPair(rest, [...actual.slice(0, i), ...actual.slice(i + 1)]));
}
