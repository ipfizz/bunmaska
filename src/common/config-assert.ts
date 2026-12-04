/** Field checks for `bunmaska.config`; each error names the config file and the field. */

import { InvalidArgumentError } from './errors';

export const assertOptionalString = (
  value: unknown,
  field: string,
  source: string,
): string | undefined => {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new InvalidArgumentError(`${source}: "${field}" must be a string`);
  }
  return value;
};

export const assertOptionalBoolean = (
  value: unknown,
  field: string,
  source: string,
): boolean | undefined => {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'boolean') {
    throw new InvalidArgumentError(`${source}: "${field}" must be a boolean`);
  }
  return value;
};

export const assertOptionalStrings = (
  value: unknown,
  field: string,
  source: string,
): readonly string[] | undefined => {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new InvalidArgumentError(`${source}: "${field}" must be an array of strings`);
  }
  return value as string[];
};

/** An object with only `known` keys, so a typo fails instead of being ignored. */
export const assertObject = (
  value: unknown,
  field: string,
  known: readonly string[],
  source: string,
): Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new InvalidArgumentError(
      `${source}: ${field === '' ? 'config' : `"${field}"`} must be an object`,
    );
  }
  for (const key of Object.keys(value)) {
    if (!known.includes(key)) {
      const path = field === '' ? key : `${field}.${key}`;
      throw new InvalidArgumentError(
        `${source}: unknown key "${path}" (known: ${known.join(', ')})`,
      );
    }
  }
  return value as Record<string, unknown>;
};
