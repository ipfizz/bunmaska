import { FFIType } from 'bun:ffi';
import { bounded } from '../deadline';
import { makeOneShotBlock } from './cocoa-block';
import { msgSendPtrPtr } from './cocoa-msgsend-variants';
import { nsDataToBytes } from './cocoa-foundation';
import { nsImageToPng } from './cocoa-native-image';
import { cocoa } from './cocoa-runtime';
import type { Handle } from './objc';

/** Milliseconds before a pending printToPDF/capturePage rejects. */
const RENDER_TIMEOUT_MS = 30_000;

/**
 * A `...WithConfiguration:completionHandler:` render with the default (nil) configuration,
 * through a D022b block. WebKit still calls the block later (nil on close), so a timeout only rejects.
 */
const render = (
  label: string,
  webview: Handle,
  selector: string,
  convert: (object: Handle) => Uint8Array,
): Promise<Uint8Array> =>
  bounded<Uint8Array>(label, RENDER_TIMEOUT_MS, (resolve, reject) => {
    const block = makeOneShotBlock(
      (object, error) => {
        const handle = BigInt(object ?? 0);
        if (handle === 0n) {
          reject(new Error(`${label} failed (NSError ${error || 'nil'})`));
          return;
        }
        try {
          resolve(convert(handle));
        } catch (cause) {
          reject(cause instanceof Error ? cause : new Error(String(cause)));
        }
      },
      [FFIType.u64, FFIType.u64],
    );
    msgSendPtrPtr(webview, cocoa().selectors.get(selector), 0n, block);
  });

/**
 * PDF bytes from `createPDFWithConfiguration:completionHandler:`: one page, screen styles.
 * ponytail: Electron paginates; printOperationWithPrintInfo: saved to a file would too.
 */
export const printToPDF = (webview: Handle): Promise<Uint8Array> =>
  render('printToPDF', webview, 'createPDFWithConfiguration:completionHandler:', nsDataToBytes);

/** PNG bytes from `takeSnapshotWithConfiguration:completionHandler:`. */
export const capturePage = (webview: Handle): Promise<Uint8Array> =>
  render('capturePage', webview, 'takeSnapshotWithConfiguration:completionHandler:', nsImageToPng);
