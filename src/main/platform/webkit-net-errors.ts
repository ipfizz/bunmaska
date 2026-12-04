// WebKit's own API codes, the same on every port: Cancelled, FileDoesNotExist, UnknownProtocol.
const WEBKIT_NETWORK_ERRORS: ReadonlyMap<number, number> = new Map([
  [302, -3],
  [303, -6],
  [301, -302],
]);

/**
 * Engine load errors as the Chromium net errors Electron reports, by error domain: a GError or
 * NSError code means nothing without its domain (GIO's 0 is "failed", the resolver's 0 is
 * "host not found"). Every cancellation is ERR_ABORTED (-3), which a load promise ignores.
 */
const NET_ERRORS_BY_DOMAIN: ReadonlyMap<string, ReadonlyMap<number, number>> = new Map([
  [
    'NSURLErrorDomain',
    new Map([
      [-999, -3], // cancelled
      [-1001, -7], // timed out: ERR_TIMED_OUT
      [-1003, -105], // cannot find host: ERR_NAME_NOT_RESOLVED
      [-1004, -102], // cannot connect: ERR_CONNECTION_REFUSED (a dev server not up yet)
      [-1006, -105], // DNS lookup failed
      [-1009, -106], // not connected: ERR_INTERNET_DISCONNECTED
      [-1100, -6], // file does not exist: ERR_FILE_NOT_FOUND
    ]),
  ],
  // Frame load interrupted by a policy change: a download, or a navigation the app cancelled.
  ['WebKitErrorDomain', new Map([[102, -3]])],
  ['WebKitPolicyError', new Map([[102, -3]])],
  ['WebKitNetworkError', WEBKIT_NETWORK_ERRORS],
  [
    'g-io-error-quark',
    new Map([
      [19, -3], // G_IO_ERROR_CANCELLED
      [24, -7], // G_IO_ERROR_TIMED_OUT
      [39, -102], // G_IO_ERROR_CONNECTION_REFUSED
    ]),
  ],
  // NOT_FOUND and TEMPORARY_FAILURE: Chromium reports every failed lookup as -105.
  [
    'g-resolver-error-quark',
    new Map([
      [0, -105],
      [1, -105],
    ]),
  ],
  // WinCairo's network layer (unverified on Windows): COULDNT_RESOLVE_HOST, COULDNT_CONNECT, TIMEDOUT.
  [
    'CurlErrorDomain',
    new Map([
      [6, -105],
      [7, -102],
      [28, -7],
    ]),
  ],
]);

/** The did-fail-load code for an engine error; a domain not in the table still maps WebKit's codes. */
export const netErrorOf = (domain: string, code: number): number =>
  NET_ERRORS_BY_DOMAIN.get(domain)?.get(code) ?? WEBKIT_NETWORK_ERRORS.get(code) ?? code;
