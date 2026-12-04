import { createLogger } from '../../common/logger';
import {
  decodeEnvelope,
  encodeEnvelope,
  type FrameStamp,
  type ReplyEnvelope,
} from '../ipc/ipc-protocol';
import { dispatchIpc, ipcMain, type SenderFrame } from './ipc-main';
import type { WebContents } from './web-contents';
import { MAIN_FRAME_ROUTING_ID } from './web-contents-events';

const log = createLogger('web-contents');

/** An unserializable result rejects the renderer's invoke instead of leaving it pending. */
const encodeReply = (reply: ReplyEnvelope): string => {
  try {
    return encodeEnvelope(reply);
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'unknown error';
    return encodeEnvelope({
      kind: 'reply',
      id: reply.id,
      ok: false,
      error: `reply could not be serialized: ${reason}`,
    });
  }
};

const senderFrame = (stamp: FrameStamp, processId: number): SenderFrame => {
  const frame: SenderFrame = Object.freeze({
    url: stamp.url,
    origin: stamp.origin,
    name: '',
    get top(): SenderFrame {
      return frame;
    },
    parent: null,
    processId,
    routingId: MAIN_FRAME_ROUTING_ID,
  });
  return frame;
};

const handleRendererEnvelope = async (
  sender: WebContents,
  json: string,
  sendToRenderer: (envelopeJson: string) => void,
): Promise<void> => {
  let envelope: ReturnType<typeof decodeEnvelope>;
  try {
    envelope = decodeEnvelope(json);
  } catch (error) {
    log.warn('dropping malformed renderer envelope', error);
    return;
  }
  if ((envelope.kind !== 'send' && envelope.kind !== 'invoke') || sender.isDestroyed()) {
    return;
  }
  const reply = await dispatchIpc(ipcMain, envelope, {
    type: 'frame',
    processId: sender.id,
    frameId: MAIN_FRAME_ROUTING_ID,
    sender,
    senderFrame: envelope.frame === undefined ? null : senderFrame(envelope.frame, sender.id),
    reply: (channel, ...args) => sender.send(channel, ...args),
  });
  if (reply !== undefined && !sender.isDestroyed()) {
    sendToRenderer(encodeReply(reply));
  }
};

/** Dispatches a renderer's `send` or `invoke` to {@link ipcMain}; an invoke's reply goes back. */
export const routeRendererEnvelope = (
  sender: WebContents,
  json: string,
  sendToRenderer: (envelopeJson: string) => void,
): void => {
  handleRendererEnvelope(sender, json, sendToRenderer).catch((error: unknown) => {
    log.error('renderer envelope dispatch failed', error);
  });
};
