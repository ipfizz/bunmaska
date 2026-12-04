import type { Rect } from '../native';
import { msgSendRectU8 } from './cocoa-msgsend-variants';
import { cocoa } from './cocoa-runtime';
import { primaryDisplayHeight, readBoxed } from './cocoa-screen';
import type { Handle } from './objc';

// Electron's rects are top-left global; AppKit's are bottom-left, flipped on the primary display.

/** The frame rect; unlike the window-server list, current right after setFrame: and when never shown. */
export const readFrame = (window: Handle): Rect => {
  const [x = 0, y = 0, width = 0, height = 0] = readBoxed(window, 'frame', 4);
  return { x, y: primaryDisplayHeight() - y - height, width, height };
};

export const writeFrame = (window: Handle, rect: Rect): void => {
  const bottomLeftY = primaryDisplayHeight() - rect.y - rect.height;
  msgSendRectU8(
    window,
    cocoa().selectors.get('setFrame:display:'),
    [rect.x, bottomLeftY, rect.width, rect.height],
    true,
  );
};

/** The size of `window`'s content view: the frame less the title bar. */
export const contentSize = (
  window: Handle,
): { readonly width: number; readonly height: number } => {
  const rt = cocoa();
  const [, , width = 0, height = 0] = readBoxed(
    rt.msgSend(window, rt.selectors.get('contentView')),
    'bounds',
    4,
  );
  return { width, height };
};
