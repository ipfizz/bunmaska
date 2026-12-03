import { FFIType, type Pointer } from 'bun:ffi';
import { dlopen } from '../dlopen';
import { libraryAccessor } from '../library-accessor';
import { cgRectArgs, RECT_F64 } from './cocoa-msgsend-variants';

// The display, idle-time, screen-capture and offscreen-bitmap symbols. Nothing returns a struct (D030).

const CORE_GRAPHICS_PATH = '/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics';

/** `kCGImageAlphaPremultipliedLast`: RGBA, the standard CG drawing format. */
export const KCG_ALPHA_PREMULTIPLIED_LAST = 1;

const CORE_GRAPHICS_SYMBOLS = {
  CGGetActiveDisplayList: {
    args: [FFIType.u32, FFIType.pointer, FFIType.pointer],
    returns: FFIType.i32,
  },
  CGMainDisplayID: { args: [], returns: FFIType.u32 },
  CGDisplayPixelsWide: { args: [FFIType.u32], returns: FFIType.u64 },
  CGDisplayPixelsHigh: { args: [FFIType.u32], returns: FFIType.u64 },
  CGDisplayRotation: { args: [FFIType.u32], returns: FFIType.f64 },
  CGDisplayIsBuiltin: { args: [FFIType.u32], returns: FFIType.u32 },
  CGDisplayIsMain: { args: [FFIType.u32], returns: FFIType.u32 },
  CGDisplayCopyDisplayMode: { args: [FFIType.u32], returns: FFIType.pointer },
  CGDisplayModeGetWidth: { args: [FFIType.pointer], returns: FFIType.u64 },
  CGDisplayModeGetPixelWidth: { args: [FFIType.pointer], returns: FFIType.u64 },
  CGDisplayModeRelease: { args: [FFIType.pointer], returns: FFIType.void },
  // (CGEventSourceStateID, CGEventType) -> CFTimeInterval seconds since that event.
  CGEventSourceSecondsSinceLastEventType: {
    args: [FFIType.i32, FFIType.u32],
    returns: FFIType.f64,
  },
  // () -> bool, never prompting: whether this app may record the screen.
  CGPreflightScreenCaptureAccess: { args: [], returns: FFIType.u8 },
  // (data /*NULL → CG owns the buffer*/, w, h, bitsPerComponent, bytesPerRow /*0 → CG picks*/,
  //  colorSpace, bitmapInfo) -> CGContextRef (NULL on failure).
  CGBitmapContextCreate: {
    args: [
      FFIType.pointer,
      FFIType.u64,
      FFIType.u64,
      FFIType.u64,
      FFIType.u64,
      FFIType.pointer,
      FFIType.u32,
    ],
    returns: FFIType.pointer,
  },
  CGBitmapContextCreateImage: { args: [FFIType.pointer], returns: FFIType.pointer },
  CGColorSpaceCreateDeviceRGB: { args: [], returns: FFIType.pointer },
  CGColorSpaceRelease: { args: [FFIType.pointer], returns: FFIType.void },
  CGContextRelease: { args: [FFIType.pointer], returns: FFIType.void },
  CGImageRelease: { args: [FFIType.pointer], returns: FFIType.void },
  // (ctx, CGRect BY VALUE (D018), image) -> void; called through the wrapper below.
  CGContextDrawImage: {
    args: [FFIType.pointer, ...RECT_F64, FFIType.pointer],
    returns: FFIType.void,
  },
} as const;

export const loadCoreGraphicsFFI = libraryAccessor('macos', 'CoreGraphics', () => {
  const { symbols } = dlopen(CORE_GRAPHICS_PATH, CORE_GRAPHICS_SYMBOLS);
  const draw = symbols.CGContextDrawImage;
  return {
    symbols: {
      ...symbols,
      CGContextDrawImage: (
        ctx: Pointer | null,
        x: number,
        y: number,
        width: number,
        height: number,
        image: Pointer | null,
      ): void => draw(ctx, ...cgRectArgs([x, y, width, height]), image),
    },
  };
});
