import { FFIType } from 'bun:ffi';
import { uiCallback } from './cef-callback';
import {
  allocImmortal,
  callMethod,
  HOST,
  NAVIGATION_ENTRY_VISITOR,
  release,
  SIZE,
  setPtr,
} from './cef-ffi';
import { cefGlue } from './cef-glue';

type Position = { readonly index: number; readonly total: number };

let visited: Position = { index: 0, total: 0 };
let visitor: number | undefined;

const sharedVisitor = (): number => {
  if (visitor === undefined) {
    const struct = allocImmortal(SIZE.navigationEntryVisitor);
    cefGlue().initBase(struct.at, SIZE.navigationEntryVisitor);
    const P = FFIType.ptr;
    const I = FFIType.i32;
    setPtr(
      struct.buf,
      NAVIGATION_ENTRY_VISITOR.visit,
      uiCallback('visit', [P, P, I, I, I], I, (_self, entry, _current, index, total) => {
        release(entry);
        visited = { index, total };
        return 0;
      }),
    );
    visitor = Number(struct.at);
  }
  return visitor;
};

/**
 * The browser's place in its session history, read from the live navigation controller (on the UI
 * thread the visit runs before this returns). CEF's own can_go_back is a copy taken at the last
 * loading-state change, so it misses a history reset made after the load stopped.
 */
export const historyPosition = (host: number): Position => {
  visited = { index: 0, total: 0 };
  callMethod(
    host,
    HOST.getNavigationEntries,
    [FFIType.ptr, FFIType.i32],
    FFIType.void,
    sharedVisitor(),
    1,
  );
  return visited;
};
