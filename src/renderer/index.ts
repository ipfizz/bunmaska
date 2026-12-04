import { createContextBridge } from './api/context-bridge';
import { createIpcRenderer } from './api/ipc-renderer';
import { createWebFrame } from './api/web-frame';

export type { IpcRenderer, IpcRendererEvent } from './api/ipc-renderer';
export type { ContextBridge } from './api/context-bridge';
export type {
  WebFrame,
  WebFrameDocument,
  WebFrameElement,
  WebFrameScope,
} from './api/web-frame';

export const ipcRenderer = createIpcRenderer();

export const contextBridge = createContextBridge();

export const webFrame = createWebFrame();
