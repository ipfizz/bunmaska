// What a frameless page's window-op message (window-controls.ts) asks of its Win32 window.

/** The `WM_NCHITTEST` codes the system size loop starts from, by the edge names the page posts. */
const HIT_TEST_BY_EDGE: ReadonlyMap<string, number> = new Map([
  ['w', 10], // HTLEFT
  ['e', 11], // HTRIGHT
  ['n', 12], // HTTOP
  ['nw', 13], // HTTOPLEFT
  ['ne', 14], // HTTOPRIGHT
  ['s', 15], // HTBOTTOM
  ['sw', 16], // HTBOTTOMLEFT
  ['se', 17], // HTBOTTOMRIGHT
]);

const CONTROLS = new Set(['minimize', 'maximize', 'unmaximize', 'toggleMaximize', 'close']);

export type WindowsWindowOp =
  | { readonly kind: 'drag' }
  | { readonly kind: 'resize'; readonly hitTest: number }
  | { readonly kind: 'minimize' | 'maximize' | 'unmaximize' | 'toggleMaximize' | 'close' };

/** What the window allows now: `canResize` is resizable and neither maximized nor fullscreen. */
export type FramelessState = { readonly canResize: boolean; readonly canMaximize: boolean };

/** The op a page's message asks for, as Windows' own caption would answer it; `undefined` drops it. */
export const windowOpFor = (json: string, state: FramelessState): WindowsWindowOp | undefined => {
  let message: unknown;
  try {
    message = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (typeof message !== 'object' || message === null) {
    return undefined;
  }
  const { op, edge, drag, clicks } = message as {
    op?: unknown;
    edge?: unknown;
    drag?: unknown;
    clicks?: unknown;
  };
  if (op === 'resize') {
    const hitTest = typeof edge === 'string' ? HIT_TEST_BY_EDGE.get(edge) : undefined;
    if (hitTest === undefined) {
      return undefined;
    }
    if (state.canResize) {
      return { kind: 'resize', hitTest };
    }
    return drag === true ? { kind: 'drag' } : undefined;
  }
  if (op === 'drag') {
    // A double-click on a caption maximizes or restores the window (WM_NCLBUTTONDBLCLK).
    if (clicks === 2) {
      return state.canMaximize ? { kind: 'toggleMaximize' } : undefined;
    }
    return { kind: 'drag' };
  }
  return typeof op === 'string' && CONTROLS.has(op) ? ({ kind: op } as WindowsWindowOp) : undefined;
};
