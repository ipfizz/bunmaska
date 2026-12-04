/** The isolated-world message handler the preload bridge posts IPC envelopes to. */
export const IPC_HANDLER_NAME = 'bunmaska';

/** The reserved invoke channel `webFrame.executeJavaScript` uses to run code in the page world. */
export const WEB_FRAME_EXECUTE_CHANNEL = '__bunmaska:webFrame.executeJavaScript';

/** The reserved invoke channel a preload that threw reports through, so main's stderr names it. */
export const PRELOAD_ERROR_CHANNEL = '__bunmaska:preload-error';
