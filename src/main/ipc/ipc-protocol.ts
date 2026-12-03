import { InvalidArgumentError } from '../../common/errors';
import { decodeIpcValue, encodeIpcValue } from '../../common/ipc-codec';

// Tagged-JSON wire format for IPC (D021, common/ipc-codec.ts): send | invoke (id-correlated) | reply.

/**
 * The sending frame's `location` as it sent, stamped by the bridge in the preload's isolated
 * world, which the page cannot reach (Windows has none, so there the page can forge it).
 */
export type FrameStamp = { readonly url: string; readonly origin: string };

export type SendEnvelope = {
  readonly kind: 'send';
  readonly channel: string;
  readonly args: readonly unknown[];
  readonly frame?: FrameStamp;
};

export type InvokeEnvelope = {
  readonly kind: 'invoke';
  readonly id: number;
  readonly channel: string;
  readonly args: readonly unknown[];
  readonly frame?: FrameStamp;
};

export type ReplyEnvelope =
  | { readonly kind: 'reply'; readonly id: number; readonly ok: true; readonly result: unknown }
  | { readonly kind: 'reply'; readonly id: number; readonly ok: false; readonly error: string };

export type IpcEnvelope = SendEnvelope | InvokeEnvelope | ReplyEnvelope;

/** Serialize an envelope, throwing where Electron's structured clone would throw. */
export const encodeEnvelope = (envelope: IpcEnvelope): string => {
  try {
    return encodeIpcValue(envelope);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new InvalidArgumentError(reason, { cause: error });
  }
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** Decode and validate wire text into a typed {@link IpcEnvelope}. */
export const decodeEnvelope = (raw: string): IpcEnvelope => {
  let parsed: unknown;
  try {
    parsed = decodeIpcValue(raw);
  } catch (error) {
    throw new InvalidArgumentError('IPC message is not a valid envelope', { cause: error });
  }
  if (!isObject(parsed)) {
    throw new InvalidArgumentError('IPC message must be an object');
  }

  const kind = parsed['kind'];
  if (kind === 'send') {
    return {
      kind: 'send',
      channel: requireChannel(parsed),
      args: requireArgs(parsed),
      ...optionalFrame(parsed),
    };
  }
  if (kind === 'invoke') {
    return {
      kind: 'invoke',
      id: requireId(parsed),
      channel: requireChannel(parsed),
      args: requireArgs(parsed),
      ...optionalFrame(parsed),
    };
  }
  if (kind === 'reply') {
    return decodeReply(parsed);
  }
  throw new InvalidArgumentError(`Unknown IPC envelope kind: ${String(kind)}`);
};

const requireChannel = (o: Record<string, unknown>): string => {
  const channel = o['channel'];
  if (typeof channel !== 'string') {
    throw new InvalidArgumentError('IPC envelope is missing a string channel');
  }
  return channel;
};

const requireArgs = (o: Record<string, unknown>): readonly unknown[] => {
  const args = o['args'];
  if (!Array.isArray(args)) {
    throw new InvalidArgumentError('IPC envelope args must be an array');
  }
  return args;
};

const optionalFrame = (o: Record<string, unknown>): { readonly frame?: FrameStamp } => {
  const frame = o['frame'];
  if (frame === undefined) {
    return {};
  }
  if (!isObject(frame) || typeof frame['url'] !== 'string' || typeof frame['origin'] !== 'string') {
    throw new InvalidArgumentError('IPC envelope frame must carry a string url and origin');
  }
  return { frame: { url: frame['url'], origin: frame['origin'] } };
};

const requireId = (o: Record<string, unknown>): number => {
  const id = o['id'];
  if (typeof id !== 'number') {
    throw new InvalidArgumentError('IPC envelope is missing a numeric id');
  }
  return id;
};

const decodeReply = (o: Record<string, unknown>): ReplyEnvelope => {
  const id = requireId(o);
  const ok = o['ok'];
  if (ok === true) {
    return { kind: 'reply', id, ok: true, result: o['result'] };
  }
  if (ok === false) {
    const error = o['error'];
    if (typeof error !== 'string') {
      throw new InvalidArgumentError('IPC error reply is missing a string error');
    }
    return { kind: 'reply', id, ok: false, error };
  }
  throw new InvalidArgumentError('IPC reply envelope is missing a boolean ok');
};
