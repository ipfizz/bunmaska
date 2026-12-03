/** The isolated-world message handler the preload bridge posts IPC envelopes to. */
export const IPC_HANDLER_NAME = 'bunmaska';

/** The reserved invoke channel `webFrame.executeJavaScript` uses to run code in the page world. */
export const WEB_FRAME_EXECUTE_CHANNEL = '__bunmaska:webFrame.executeJavaScript';
