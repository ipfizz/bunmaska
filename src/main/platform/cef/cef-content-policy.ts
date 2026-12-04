import { createLogger } from '../../../common/logger';

const log = createLogger('cef');

/** Chromium's net error for a load the embedder refused. */
export const ERR_BLOCKED_BY_CLIENT = -20;

// Blink v1 runs its renderers unsandboxed (D048), so nothing from the network runs unasked.
export const REMOTE_REFUSED =
  "Blink runs pages without Chromium's renderer sandbox, so a window loads remote http(s) " +
  'content only when its webPreferences.sandbox is false';

const LOOPBACK_V4 = /^127(?:\.\d{1,3}){3}$/;

/** http(s) from any host but loopback, where a dev server or a local backend runs. */
export const isRemoteUrl = (url: string): boolean => {
  if (!URL.canParse(url)) {
    return false;
  }
  const { protocol, hostname } = new URL(url);
  const loopback =
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '[::1]' ||
    LOOPBACK_V4.test(hostname);
  return (protocol === 'http:' || protocol === 'https:') && !loopback;
};

let warned = false;

/** Whether a window may load `url`; the first remote one says, once, what Blink did with it. */
export const mayLoad = (url: string, remoteAllowed: boolean): boolean => {
  if (!isRemoteUrl(url)) {
    return true;
  }
  if (!warned) {
    warned = true;
    log.warn(
      remoteAllowed
        ? `${url} runs without a renderer sandbox (webPreferences.sandbox: false): load only content you trust`
        : `${REMOTE_REFUSED}: refused ${url}`,
    );
  }
  return remoteAllowed;
};
