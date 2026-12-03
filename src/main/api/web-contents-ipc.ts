import { createLogger } from '../../common/logger';
import { decodeEnvelope, encodeEnvelope, type ReplyEnvelope } from '../ipc/ipc-protocol';
import { dispatchIpc, ipcMain } from './ipc-main';
import type { WebContents } from './web-contents';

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
    sender,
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
