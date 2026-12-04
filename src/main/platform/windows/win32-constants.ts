// The window styles, commands and messages more than one Windows window file uses, kept once so a
// style swap (fullscreen, setResizable) cannot drift from the style a window is created with.

export const WS_OVERLAPPEDWINDOW = 0x00cf0000;
export const WS_POPUP = 0x80000000;
export const WS_CHILD = 0x40000000;
export const WS_VISIBLE = 0x10000000;
export const WS_CLIPCHILDREN = 0x02000000;
export const WS_THICKFRAME = 0x00040000;
export const WS_MAXIMIZEBOX = 0x00010000;

export const SW_HIDE = 0;
export const SW_MAXIMIZE = 3;
export const SW_SHOWNOACTIVATE = 4;
export const SW_SHOW = 5;
export const SW_MINIMIZE = 6;
export const SW_RESTORE = 9;

export const SWP_NOSIZE = 0x0001;
export const SWP_NOMOVE = 0x0002;
export const SWP_NOZORDER = 0x0004;
export const SWP_NOACTIVATE = 0x0010;
export const SWP_FRAMECHANGED = 0x0020;

export const GWL_STYLE = -16;
export const GWL_EXSTYLE = -20;

export const WM_CLOSE = 0x0010;
/** Broadcast to top-level windows when a system setting changes; `wParam`/`lParam` name which. */
export const WM_SETTINGCHANGE = 0x001a;
export const WM_NCLBUTTONDOWN = 0x00a1;
/** The caption's hit-test code: a press there starts the system move loop. */
export const HTCAPTION = 2;
