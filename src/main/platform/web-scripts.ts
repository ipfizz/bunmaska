import {
  generateChannelId,
  generateIsolatedChannelSetup,
  generateIsolatedHostSource,
  generatePageWorldStub,
} from '../../renderer/api/cross-world-bridge';
import { generatePreloadBootstrap } from '../../renderer/preload-bootstrap';
import { generateDomReadyScript } from './dom-ready';
import { dragRegionScript, windowControlsScript } from './window-controls';

export { IPC_HANDLER_NAME } from '../../common/wire-names';

/** The page-world handler the Windows `executeJavaScript` wrapper posts its result to. */
export const EXEC_HANDLER_NAME = 'bunmaskaExec';

/** The isolated world (Electron `contextIsolation`) the bridge and user preload run in. */
export const PRELOAD_WORLD_NAME = 'BunmaskaPreload';

/** Delivers an envelope to the isolated-world bridge; a no-op until the bridge exists. */
export const dispatchScript = (envelopeJson: string): string =>
  `window.__bunmaska && window.__bunmaska._dispatch(${JSON.stringify(envelopeJson)});`;

export type InjectedScriptOptions = {
  readonly preloadScript?: string | undefined;
  readonly frame?: boolean | undefined;
  /** The world whose `dom-ready` handler the backend registered; `none` when it has its own signal. */
  readonly domReadyWorld: 'isolated' | 'page' | 'none';
  /** Only where the page world IS the bridge world (Windows), see {@link windowControlsScript}. */
  readonly nativeOpChannel?: boolean;
  /** A frameless window's drag regions report from the isolated world, see {@link dragRegionScript}. */
  readonly isolatedDrag?: boolean;
  /** A press on a frameless window's border resizes it (Linux, Windows). */
  readonly resizeEdges?: boolean;
};

/**
 * Every backend's document-start scripts per world, each list in injection order; a
 * single-world backend injects `isolated` then `page`. The order is a security contract:
 * the contextBridge host must install `exposeInMainWorld` before the user preload runs.
 */
export const injectedScripts = (
  options: InjectedScriptOptions,
): { readonly isolated: string[]; readonly page: string[] } => {
  const channelId = generateChannelId();
  const domReady = generateDomReadyScript();
  return {
    isolated: [
      generateIsolatedChannelSetup(channelId),
      generatePreloadBootstrap(),
      generateIsolatedHostSource(channelId),
      ...(options.preloadScript !== undefined ? [options.preloadScript] : []),
      ...(options.domReadyWorld === 'isolated' ? [domReady] : []),
      ...(options.frame === false && options.isolatedDrag === true
        ? [dragRegionScript({ resizeEdges: options.resizeEdges === true })]
        : []),
    ],
    // Where the page world is separate, never put __bunmaska in it: that defeats context isolation.
    page: [
      generatePageWorldStub(channelId),
      // Electron ignores drag regions in a framed window, so only a frameless one pays for the scan.
      // ponytail: --app-region mirror only off Windows; window-op controls wait for the isolated bridge (D045)
      ...(options.frame === false
        ? [
            windowControlsScript({
              nativeOpChannel: options.nativeOpChannel === true,
              resizeEdges: options.resizeEdges === true,
            }),
          ]
        : []),
      ...(options.domReadyWorld === 'page' ? [domReady] : []),
    ],
  };
};
