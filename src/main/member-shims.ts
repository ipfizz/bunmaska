import { BunmaskaError } from '../common/errors';
import { createLogger } from '../common/logger';

const log = createLogger('electron-compat');

/**
 * Electron members Bunmaska only shims. An `inert` one has nothing on WebKit to act on: it warns
 * once and returns Electron's shape. An `unsupported` one throws, because a security or routing
 * hook that silently did nothing would leave the app exposed or broken without a trace.
 */
const MEMBER_SHIMS = {
  'app.commandLine.appendArgument': ['inert', 'Chromium arguments have no meaning on WebKit'],
  'app.commandLine.appendSwitch': [
    'inert',
    'Chromium switches have no meaning on WebKit (hasSwitch still reads it back)',
  ],
  'app.disableHardwareAcceleration': ['inert', 'WebKit decides on GPU use itself'],
  'app.enableSandbox': ['inert', "pages never get Node, as under Electron's sandbox"],
  'app.setAboutPanelOptions': ['inert', 'the about panel cannot be customized'],
  'BrowserWindow.setIcon': ['inert', "a window shows the packaged app's icon (bunmaska build's)"],
  'webContents.setVisualZoomLevelLimits': ['inert', "pinch zoom follows WebKit's own default"],
  'BrowserWindow.setMenu': [
    'inert',
    'every window shows the application menu (Menu.setApplicationMenu), never one of its own',
  ],
  'crashReporter.start': ['inert', 'Bunmaska collects no crash reports'],
  'session.setPermissionRequestHandler': [
    'inert',
    "this platform's engine decides permissions itself and never asks the app",
  ],
  'session.setPermissionCheckHandler': [
    'inert',
    'WebKit answers permission checks itself and never asks the app',
  ],
  'protocol.registerSchemesAsPrivileged': [
    'inert',
    "custom schemes keep WebKit's default privileges",
  ],
  'app.setAsDefaultProtocolClient': [
    'inert',
    'URL schemes are registered when the app is built, not at runtime; this returns false',
  ],
  'app.removeAsDefaultProtocolClient': [
    'inert',
    'URL schemes are registered when the app is built, not at runtime; this returns false',
  ],
  'app.isDefaultProtocolClient': [
    'inert',
    'Bunmaska cannot read the default handler; this returns false',
  ],
  'app.setLoginItemSettings': [
    'inert',
    'launch at login is not registered at runtime; getLoginItemSettings reports not-registered',
  ],
  'session.fromPartition': [
    'unsupported',
    'there is one session, session.defaultSession, and a partition must not share its cookies',
  ],
  'webPreferences.partition': [
    'unsupported',
    'there is one session, session.defaultSession, and a partition must not share its cookies',
  ],
  'session.webRequest': [
    'unsupported',
    'WebKit has no request interception; set a Content-Security-Policy with a <meta> tag',
  ],
} as const;

type Shims = typeof MEMBER_SHIMS;
type MemberIn<Tier extends string> = {
  [Member in keyof Shims]: Shims[Member][0] extends Tier ? Member : never;
}[keyof Shims];

const warned = new Set<string>();

/** Logs once per member that the call had no effect. */
export const warnInert = (member: MemberIn<'inert'>): void => {
  if (warned.has(member)) {
    return;
  }
  warned.add(member);
  log.warn(`${member}() has no effect in Bunmaska: ${MEMBER_SHIMS[member][1]}`);
};

/** The error an unsupported member throws (code `ERR_NOT_SUPPORTED`). */
export const unsupportedMember = (member: MemberIn<'unsupported'>): BunmaskaError =>
  new BunmaskaError(
    `Bunmaska: '${member}' is not supported: ${MEMBER_SHIMS[member][1]}. See https://bunmaska.org/docs/migrating/parity`,
    { code: 'ERR_NOT_SUPPORTED' },
  );

/** @internal */
export const resetInertWarningsForTesting = (): void => {
  warned.clear();
};
