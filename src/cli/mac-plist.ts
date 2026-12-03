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

/** One `<key>` and its value, at the top level of a plist `<dict>`. */
export const plistEntry = (key: string, value: string | boolean): string =>
  `  <key>${escapeXml(key)}</key>\n  ${
    typeof value === 'boolean' ? `<${value}/>` : `<string>${escapeXml(value)}</string>`
  }`;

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

export type InfoPlistOptions = {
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
  return plistDocument(entries);
};
