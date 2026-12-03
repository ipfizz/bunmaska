import type { BunmaskaMacConfig, PlistValue } from '../common/config-mac';
import { numericVersion } from './build-common';

// The minos `bun build --compile` stamps into the Mach-O (Bun 1.4.2).
const MINIMUM_SYSTEM_VERSION = '13.0';

const escapeXml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

const plistValue = (value: PlistValue, indent: string): string[] => {
  if (typeof value === 'string') {
    return [`${indent}<string>${escapeXml(value)}</string>`];
  }
  if (typeof value === 'boolean') {
    return [`${indent}<${value}/>`];
  }
  if (typeof value === 'number') {
    const type = Number.isSafeInteger(value) ? 'integer' : 'real';
    return [`${indent}<${type}>${value}</${type}>`];
  }
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    return [
      `${indent}<array>`,
      ...value.flatMap((item) => plistValue(item, inner)),
      `${indent}</array>`,
    ];
  }
  return [
    `${indent}<dict>`,
    ...Object.entries(value).flatMap(([key, item]) => [
      `${inner}<key>${escapeXml(key)}</key>`,
      ...plistValue(item, inner),
    ]),
    `${indent}</dict>`,
  ];
};

/** One `<key>` and its value, at the top level of a plist `<dict>`. */
export const plistEntry = (key: string, value: PlistValue): string =>
  [`  <key>${escapeXml(key)}</key>`, ...plistValue(value, '  ')].join('\n');

/** An XML property list whose root dict holds `entries`. */
export const plistDocument = (entries: readonly string[]): string =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    ...entries,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');

export type InfoPlistOptions = Pick<BunmaskaMacConfig, 'protocols' | 'extendInfo'> & {
  readonly name: string;
  readonly bundleId: string;
  readonly version: string;
  readonly iconFile?: string;
};

export const buildInfoPlist = (opts: InfoPlistOptions): string => {
  const entries = [
    plistEntry('CFBundleName', opts.name),
    plistEntry('CFBundleDisplayName', opts.name),
    plistEntry('CFBundleIdentifier', opts.bundleId),
    plistEntry('CFBundleExecutable', opts.name),
    plistEntry('CFBundlePackageType', 'APPL'),
    plistEntry('CFBundleInfoDictionaryVersion', '6.0'),
    plistEntry('CFBundleShortVersionString', numericVersion(opts.version)),
    plistEntry('CFBundleVersion', numericVersion(opts.version)),
    plistEntry('LSMinimumSystemVersion', MINIMUM_SYSTEM_VERSION),
    plistEntry('NSHighResolutionCapable', true),
  ];
  if (opts.iconFile !== undefined) {
    entries.push(plistEntry('CFBundleIconFile', opts.iconFile));
  }
  if (opts.protocols !== undefined) {
    entries.push(
      plistEntry('CFBundleURLTypes', [
        { CFBundleURLName: opts.bundleId, CFBundleURLSchemes: opts.protocols },
      ]),
    );
  }
  // The config refuses keys written above (config-mac.ts).
  for (const [key, value] of Object.entries(opts.extendInfo ?? {})) {
    entries.push(plistEntry(key, value));
  }
  return plistDocument(entries);
};
