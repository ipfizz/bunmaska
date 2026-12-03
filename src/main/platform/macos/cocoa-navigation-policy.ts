import { nsString, nsStringToString } from './cocoa-foundation';
import { msgSendPtrReturnsU8, msgSendReturnsI64, msgSendReturnsU8 } from './cocoa-msgsend-variants';
import { cocoa } from './cocoa-runtime';
import { openExternal } from './cocoa-shell';
import type { Handle } from './objc';

/** `WKNavigationActionPolicy`. */
export const POLICY_CANCEL = 0n;
export const POLICY_ALLOW = 1n;
const POLICY_DOWNLOAD = 2n;

/** `WKNavigationType`s a page or its user starts: a link, a form, a script (`Other`). */
const PAGE_STARTED_TYPES: ReadonlySet<bigint> = new Set([0n, 1n, -1n]);

export type NavigationPolicy = {
  /** Asked about a main-frame navigation the page or the user started; `false` cancels it. */
  readonly allows: (url: string) => boolean;
  /** The schemes the view serves itself (`protocol.handle`), which WebKit does not know. */
  readonly servedSchemes: readonly string[];
};

const absoluteString = (nsUrl: Handle): string =>
  nsStringToString(cocoa().msgSend(nsUrl, cocoa().selectors.get('absoluteString')));

/** A server redirect is asked about again, but it is no new navigation: `_isRedirect` (SPI). */
const isRedirect = (action: Handle): boolean => {
  const rt = cocoa();
  const selector = rt.selectors.get('_isRedirect');
  // An unknown selector raises an ObjC exception, which no JS try/catch can stop.
  const responds = msgSendPtrReturnsU8(action, rt.selectors.get('respondsToSelector:'), selector);
  return responds === 1 && msgSendReturnsU8(action, selector) === 1;
};

/**
 * What WebKit decides when no delegate does, which implementing the method takes over: download
 * when asked, load what WebKit or a served scheme can, and hand a main-frame URL it cannot
 * (mailto:, another app's link) to the OS instead of failing the load.
 */
const enginePolicy = (
  action: Handle,
  nsUrl: Handle,
  mainFrame: boolean,
  servedSchemes: readonly string[],
): bigint => {
  const rt = cocoa();
  if (msgSendReturnsU8(action, rt.selectors.get('shouldPerformDownload')) === 1) {
    return POLICY_DOWNLOAD;
  }
  if (nsUrl === 0n) {
    return POLICY_ALLOW;
  }
  const scheme = nsStringToString(rt.msgSend(nsUrl, rt.selectors.get('scheme'))).toLowerCase();
  const handled = msgSendPtrReturnsU8(
    rt.classes.get('WKWebView'),
    rt.selectors.get('handlesURLScheme:'),
    nsString(scheme),
  );
  if (handled === 1 || servedSchemes.includes(scheme)) {
    return POLICY_ALLOW;
  }
  // A file URL never goes to the OS: opening one would run it.
  if (mainFrame && msgSendReturnsU8(nsUrl, rt.selectors.get('isFileURL')) !== 1) {
    openExternal(absoluteString(nsUrl));
  }
  return POLICY_CANCEL;
};

/** The `WKNavigationActionPolicy` for `action`: will-navigate's say first, then WebKit's own. */
export const navigationPolicy = (action: Handle, policy: NavigationPolicy): bigint => {
  const rt = cocoa();
  const target = rt.msgSend(action, rt.selectors.get('targetFrame'));
  // No target frame is a new window: the UI delegate's window.open handling decides.
  if (target === 0n) {
    return POLICY_ALLOW;
  }
  const request = rt.msgSend(action, rt.selectors.get('request'));
  const nsUrl = request === 0n ? 0n : rt.msgSend(request, rt.selectors.get('URL'));
  const mainFrame = msgSendReturnsU8(target, rt.selectors.get('isMainFrame')) === 1;
  const type = msgSendReturnsI64(action, rt.selectors.get('navigationType'));
  if (
    mainFrame &&
    nsUrl !== 0n &&
    PAGE_STARTED_TYPES.has(type) &&
    !isRedirect(action) &&
    !policy.allows(absoluteString(nsUrl))
  ) {
    return POLICY_CANCEL;
  }
  return enginePolicy(action, nsUrl, mainFrame, policy.servedSchemes);
};
