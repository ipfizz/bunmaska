/** WebKit's own load-error codes (every port shares them) as the Chromium net errors Electron reports. */
const NET_ERROR_BY_WEBKIT_CODE: ReadonlyMap<number, number> = new Map([
  // Cancelled: ERR_ABORTED, which a load promise ignores, so the load that replaced it is no failure.
  [302, -3],
  // FileDoesNotExist: ERR_FILE_NOT_FOUND.
  [303, -6],
]);

/** The did-fail-load code for a WebKitGTK or WinCairo error code. */
export const netErrorOfWebKitCode = (code: number): number =>
  NET_ERROR_BY_WEBKIT_CODE.get(code) ?? code;
