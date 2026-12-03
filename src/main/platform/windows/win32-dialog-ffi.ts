import { FFIType } from 'bun:ffi';
import { dlopen } from '../dlopen';
import { libraryAccessor } from '../library-accessor';

/**
 * `GetOpenFileNameW`/`GetSaveFileNameW` each take one `OPENFILENAMEW` by pointer and run
 * their OWN modal message loop, returning `TRUE` when the user confirmed. The struct is
 * built field-by-field in `windows-dialog.ts`; the offsets there match the x64 layout.
 */
const COMDLG32_SYMBOLS = {
  // (LPOPENFILENAMEW) -> BOOL
  GetOpenFileNameW: { args: [FFIType.ptr], returns: FFIType.i32 },
  // (LPOPENFILENAMEW) -> BOOL
  GetSaveFileNameW: { args: [FFIType.ptr], returns: FFIType.i32 },
  // () -> DWORD - why the last call returned FALSE; 0 when the user cancelled.
  CommDlgExtendedError: { args: [], returns: FFIType.u32 },
} as const;

/** Open comdlg32.dll and return its file-dialog symbol table. Memoised; Windows-only. */
export const loadComdlg32 = libraryAccessor('windows', 'comdlg32', () =>
  dlopen('comdlg32.dll', COMDLG32_SYMBOLS),
);
