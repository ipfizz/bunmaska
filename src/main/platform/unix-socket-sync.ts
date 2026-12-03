import { FFIType } from 'bun:ffi';
import { closeSync, openSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { currentPlatform } from '../../common/platform';
import { dlopen } from './dlopen';

const AF_UNIX = 1;
const SOCK_STREAM = 1;
/** A primary that stops reading must not hang the launch handing off to it. */
const SEND_TIMEOUT_SECONDS = 2;

/** `sun_path`'s size, its NUL included. */
const SUN_PATH_BYTES = { macos: 104, linux: 108 } as const;

const SOCKET_SYMBOLS = {
  socket: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  setsockopt: {
    args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.u32],
    returns: FFIType.i32,
  },
  connect: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  // (fd, buf, len, flags) -> ssize_t; a short send is retried for the rest.
  send: { args: [FFIType.i32, FFIType.ptr, FFIType.u64, FFIType.i32], returns: FFIType.i64 },
  close: { args: [FFIType.i32], returns: FFIType.i32 },
} as const;

const loadLibc = () =>
  dlopen(
    currentPlatform() === 'macos' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6',
    SOCKET_SYMBOLS,
  );

let libc: ReturnType<typeof loadLibc> | undefined;

/** `struct sockaddr_un` for `path`: macOS leads with a length byte, Linux with a 16-bit family. */
const socketAddress = (path: string): Uint8Array => {
  const bytes = Buffer.from(path, 'utf8');
  const address = new Uint8Array(2 + bytes.length + 1);
  if (currentPlatform() === 'macos') {
    address[0] = address.length;
    address[1] = AF_UNIX;
  } else {
    new DataView(address.buffer).setUint16(0, AF_UNIX, true);
  }
  address.set(bytes, 2);
  return address;
};

/** `struct timeval` on 64-bit macOS and Linux: an 8-byte `tv_sec`, then `tv_usec`. */
const timeval = (seconds: number): Uint8Array => {
  const value = new Uint8Array(16);
  new DataView(value.buffer).setBigInt64(0, BigInt(seconds), true);
  return value;
};

const sendAll = (bytes: Uint8Array, send: (rest: Uint8Array) => number): void => {
  for (let offset = 0; offset < bytes.length; ) {
    const sent = send(bytes.subarray(offset));
    if (sent <= 0) {
      return;
    }
    offset += sent;
  }
};

/** SO_SNDTIMEO, and SO_NOSIGPIPE or MSG_NOSIGNAL: a peer that closed errs instead of killing us. */
const SOCKET_OPTIONS = {
  macos: { level: 0xffff, sendTimeout: 0x1005, noSigpipe: 0x1022, sendFlags: 0 },
  linux: { level: 1, sendTimeout: 21, noSigpipe: undefined, sendFlags: 0x4000 },
} as const;

const connectAndSend = (path: string, bytes: Uint8Array, platform: 'macos' | 'linux'): boolean => {
  libc ??= loadLibc();
  const { symbols } = libc;
  const options = SOCKET_OPTIONS[platform];
  const fd = symbols.socket(AF_UNIX, SOCK_STREAM, 0);
  if (fd < 0) {
    return false;
  }
  try {
    symbols.setsockopt(fd, options.level, options.sendTimeout, timeval(SEND_TIMEOUT_SECONDS), 16);
    if (options.noSigpipe !== undefined) {
      symbols.setsockopt(fd, options.level, options.noSigpipe, new Int32Array([1]), 4);
    }
    const address = socketAddress(path);
    if (symbols.connect(fd, address, address.length) !== 0) {
      return false;
    }
    // A listener proves the peer alive even when a wedged one times the send out.
    sendAll(bytes, (rest) => Number(symbols.send(fd, rest, rest.length, options.sendFlags)));
    return true;
  } finally {
    symbols.close(fd);
  }
};

/**
 * Connects to the unix socket at `socketPath`, sends `bytes` and closes, all before returning:
 * `true` when something listens there (it got `bytes` unless it stopped reading). `undefined`
 * where this cannot try: Windows, and a macOS path longer than `sun_path` (Linux reaches one
 * through its directory's /proc/self/fd entry).
 */
export const sendToUnixSocketSync = (
  socketPath: string,
  bytes: Uint8Array,
): boolean | undefined => {
  const platform = currentPlatform();
  if (platform === 'windows') {
    return undefined;
  }
  if (Buffer.byteLength(socketPath) < SUN_PATH_BYTES[platform]) {
    return connectAndSend(socketPath, bytes, platform);
  }
  if (platform === 'macos') {
    return undefined;
  }
  let dirFd: number;
  try {
    dirFd = openSync(dirname(socketPath), 'r');
  } catch {
    return false;
  }
  try {
    return connectAndSend(`/proc/self/fd/${dirFd}/${basename(socketPath)}`, bytes, platform);
  } finally {
    closeSync(dirFd);
  }
};
