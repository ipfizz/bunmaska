import { service } from '../platform/index';
import { type NativeImage, nativeImage } from './native-image';

/** Electron's `clipboard.write` data. `rtf` and `bookmark` are accepted and dropped. */
export type ClipboardWriteData = {
  readonly text?: string;
  readonly html?: string;
  readonly image?: NativeImage;
  readonly rtf?: string;
  readonly bookmark?: string;
};

/** Reads are async everywhere because GDK 4 can only read async (D033); Electron's are sync. */
export type Clipboard = {
  /** `''` if the clipboard holds no text. */
  readText(): Promise<string>;
  writeText(text: string): void;
  /** `''` if the clipboard holds no HTML. */
  readHTML(): Promise<string>;
  writeHTML(markup: string): void;
  /** An empty {@link NativeImage} if the clipboard holds no image. */
  readImage(): Promise<NativeImage>;
  /** Written as PNG. */
  writeImage(image: NativeImage): void;
  /** Every format at once, so a later paste picks the one it understands. */
  write(data: ClipboardWriteData): void;
  /** MIME type names. */
  availableFormats(): string[];
  /** Whether {@link availableFormats} lists `format`. */
  has(format: string): boolean;
  clear(): void;
};

const { get: getBackend, setForTesting } = service('clipboard');

/** @internal */
export const setClipboardBackendForTesting = setForTesting;

export const clipboard: Clipboard = {
  async readText() {
    return getBackend().readText();
  },
  writeText(text) {
    getBackend().writeText(text);
  },
  async readHTML() {
    return getBackend().readHTML();
  },
  writeHTML(markup) {
    getBackend().writeHTML(markup);
  },
  async readImage() {
    const png = await getBackend().readImage();
    return png.length === 0 ? nativeImage.createEmpty() : nativeImage.createFromBuffer(png);
  },
  writeImage(image) {
    getBackend().writeImage(image.toPNG());
  },
  write({ text, html, image }) {
    getBackend().write({
      ...(text !== undefined ? { text } : {}),
      ...(html !== undefined ? { html } : {}),
      ...(image !== undefined ? { image: image.toPNG() } : {}),
    });
  },
  availableFormats() {
    return getBackend().availableFormats();
  },
  has(format) {
    return getBackend().availableFormats().includes(format);
  },
  clear() {
    getBackend().clear();
  },
};
