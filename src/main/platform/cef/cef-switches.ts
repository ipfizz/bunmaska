import { FFIType, type Pointer } from 'bun:ffi';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  COMMAND_LINE,
  callMethod,
  cefLibrary,
  cefString,
  readCefString,
  toAddress,
} from './cef-ffi';

/**
 * Browser-process switches asking Chrome's layer (which CEF always boots) to stay off
 * the network on its own.
 */
const CHROMIUM_SWITCHES = [
  'disable-background-networking',
  'disable-component-update',
  'disable-sync',
  'disable-default-apps',
  'disable-domain-reliability',
  'disable-client-side-phishing-detection',
  'no-first-run',
  'no-default-browser-check',
  // Chromium keeps its cookie key in a Keychain item every CEF app shares ("Chromium
  // Safe Storage"); another app's item makes ours prompt, and every HTTP load waits on it.
  'use-mock-keychain',
] as const;

/**
 * Chrome features that still call Google with the switches above (measured on CEF 154):
 * the AI Mode eligibility check (www.google.com/async/folae), network time
 * (clients2.google.com/time), the default search engine preconnect (www.google.com) and
 * Autofill's form-signature queries (content-autofill.googleapis.com, on any page with a form).
 */
const DISABLED_FEATURES = [
  'AimEnabled',
  'NetworkTimeServiceQuerying',
  'PreconnectToSearch',
  'AutofillServerCommunication',
];

/** The `disable-features` value: CEF already set its own, and a second value replaces them. */
export const mergeDisabledFeatures = (existing: string): string =>
  [...new Set([...existing.split(','), ...DISABLED_FEATURES])].filter(Boolean).join(',');

/** Every switch the browser process needs, applied to CEF's `cef_command_line_t`. */
export const appendChromiumSwitches = (commandLine: number, profile: string): void => {
  const keep: unknown[] = [];
  const call = (method: number, returns: FFIType, ...values: string[]): unknown =>
    callMethod(
      commandLine,
      method,
      values.map(() => FFIType.ptr),
      returns,
      ...values.map((value) => cefString(value, keep)),
    );
  const append = (name: string, value: string): void => {
    call(COMMAND_LINE.appendSwitchWithValue, FFIType.void, name, value);
  };
  for (const name of CHROMIUM_SWITCHES) {
    call(COMMAND_LINE.appendSwitch, FFIType.void, name);
  }
  // Electron's default file:// privileges; universal access (CORS for http too) stays off.
  call(COMMAND_LINE.appendSwitch, FFIType.void, 'allow-file-access-from-files');
  const cefDisabled = toAddress(call(COMMAND_LINE.getSwitchValue, FFIType.ptr, 'disable-features'));
  append('disable-features', mergeDisabledFeatures(readCefString(cefDisabled)));
  if (cefDisabled !== 0) {
    cefLibrary().symbols.cef_string_userfree_utf16_free(cefDisabled as Pointer);
  }
  // Chrome POSTs accounts.google.com/ListAccounts at every launch and no switch, feature or
  // pref stops it (CEF issue #4276); an unresolvable URL fails it before any DNS or socket.
  append('gaia-config-contents', '{"urls":{"list_accounts_url":{"url":"data:,"}}}');
  // The on-device AI model manifest registers with the component updater and downloads on
  // every launch, --disable-component-update or not; an empty local override skips it. Last:
  // the only step that can throw (an unwritable profile) must not cost the switches above.
  const manifest = join(profile, 'bunmaska-model-manifest.json');
  writeFileSync(manifest, '{}');
  append('optimization-guide-manifest-override', manifest);
};
