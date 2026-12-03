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

export type InfoPlistOptions = {
  readonly name: string;
  readonly bundleId: string;
  readonly version: string;
  readonly iconFile?: string;
};

const plistString = (key: string, value: string): string =>
  `  <key>${key}</key>\n  <string>${escapeXml(value)}</string>`;

export const buildInfoPlist = (opts: InfoPlistOptions): string => {
  const entries = [
    plistString('CFBundleName', opts.name),
    plistString('CFBundleDisplayName', opts.name),
    plistString('CFBundleIdentifier', opts.bundleId),
    plistString('CFBundleExecutable', opts.name),
    plistString('CFBundlePackageType', 'APPL'),
    plistString('CFBundleInfoDictionaryVersion', '6.0'),
    plistString('CFBundleShortVersionString', numericVersion(opts.version)),
    plistString('CFBundleVersion', numericVersion(opts.version)),
    plistString('LSMinimumSystemVersion', MINIMUM_SYSTEM_VERSION),
    '  <key>NSHighResolutionCapable</key>\n  <true/>',
  ];
  if (opts.iconFile !== undefined) {
    entries.push(plistString('CFBundleIconFile', opts.iconFile));
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    ...entries,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
};
