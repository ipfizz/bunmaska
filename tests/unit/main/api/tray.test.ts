import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { app, resetAppForTesting } from '../../../../src/main/api/app';
import { Menu, setMenuRealizerForTesting } from '../../../../src/main/api/menu';
import { setTrayBackendForTesting, Tray, type TrayImage } from '../../../../src/main/api/tray';
import type {
  TrayBackend,
  TrayImageOptions,
  TrayInstance,
} from '../../../../src/main/platform/services';

type FakeInstance = TrayInstance & {
  readonly image: string;
  toolTips: string[];
  titles: string[];
  images: string[];
  imageOptions: (TrayImageOptions | undefined)[];
  menus: unknown[];
  destroyed: boolean;
  click: (() => void) | undefined;
};

let created: FakeInstance[];

const makeInstance = (image: string): FakeInstance => {
  const instance: FakeInstance = {
    image,
    toolTips: [],
    titles: [],
    images: [],
    imageOptions: [],
    menus: [],
    destroyed: false,
    click: undefined,
    setToolTip: (toolTip) => {
      instance.toolTips.push(toolTip);
    },
    setTitle: (title) => {
      instance.titles.push(title);
    },
    setImage: (img, options) => {
      instance.images.push(img);
      instance.imageOptions.push(options);
    },
    setContextMenu: (menu) => {
      instance.menus.push(menu);
    },
    onClick: (cb) => {
      instance.click = cb;
    },
    destroy: () => {
      instance.destroyed = true;
    },
    isDestroyed: () => instance.destroyed,
  };
  return instance;
};

let createOptions: (TrayImageOptions | undefined)[] = [];
let createAppNames: (string | undefined)[] = [];

beforeEach(() => {
  created = [];
  createOptions = [];
  createAppNames = [];
  const fake: TrayBackend = {
    create: (image, options, appName) => {
      const instance = makeInstance(image);
      created.push(instance);
      createOptions.push(options);
      createAppNames.push(appName);
      return instance;
    },
  };
  setTrayBackendForTesting(fake);
});

afterEach(() => {
  setTrayBackendForTesting(undefined);
});

describe('Tray construction', () => {
  test('is a Node EventEmitter for Electron compatibility', () => {
    expect(new Tray('/tmp/icon.png')).toBeInstanceOf(EventEmitter);
  });

  test('creates one native instance with the given image path', () => {
    new Tray('/tmp/icon.png');
    expect(created).toHaveLength(1);
    expect(created[0]?.image).toBe('/tmp/icon.png');
  });

  test("tells the backend the app's name", () => {
    app.setName('Notes Test');
    try {
      new Tray('/tmp/icon.png');
    } finally {
      resetAppForTesting(app);
    }
    expect(createAppNames).toEqual(['Notes Test']);
  });

  test('starts not destroyed', () => {
    expect(new Tray('/tmp/icon.png').isDestroyed()).toBe(false);
  });

  test('accepts a NativeImage by materializing its PNG to a temp file (Electron parity)', async () => {
    const { readFileSync } = await import('node:fs');
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const fakeImage = { toPNG: () => png, isTemplateImage: () => false } as unknown as TrayImage;
    const tray = new Tray(fakeImage);
    const path = created[0]?.image ?? '';
    expect(path.endsWith('icon.png')).toBe(true);
    expect(Array.from(readFileSync(path))).toEqual(Array.from(png));
    tray.destroy();
  });

  test('destroy removes the temp icon it materialized', async () => {
    const { existsSync } = await import('node:fs');
    const fakeImage = {
      toPNG: () => Buffer.from([0x89]),
      isTemplateImage: () => false,
    } as unknown as TrayImage;
    const tray = new Tray(fakeImage);
    const path = created[0]?.image ?? '';
    expect(existsSync(path)).toBe(true);
    tray.destroy();
    expect(existsSync(path)).toBe(false);
  });

  test('carries a NativeImage template flag to the backend', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const fakeImage = { toPNG: () => png, isTemplateImage: () => true } as unknown as TrayImage;
    new Tray(fakeImage).destroy();
    expect(createOptions[0]).toEqual({ template: true });
  });

  test("a path named like Electron's iconTemplate.png is a macOS template image", () => {
    new Tray('/icons/trayTemplate.png');
    new Tray('/icons/trayTemplate@2x.png');
    new Tray('/icons/tray.png').setImage('/icons/busyTemplate.png');
    expect(createOptions.map((options) => options?.template)).toEqual([true, true, false]);
    expect(created[2]?.imageOptions).toEqual([{ template: true }]);
  });

  test("a NativeImage icon's temp folder is removed at exit, even without destroy()", async () => {
    const { existsSync } = await import('node:fs');
    const fakeImage = {
      toPNG: () => Buffer.from([0x89]),
      isTemplateImage: () => false,
    } as unknown as TrayImage;
    const before = process.listeners('exit');
    new Tray(fakeImage);
    const added = process.listeners('exit').filter((listener) => !before.includes(listener));
    expect(added).toHaveLength(1);
    added[0]?.(0);
    process.removeListener('exit', added[0] as () => void);
    expect(existsSync(created[0]?.image ?? '')).toBe(false);
  });

  test('destroy() drops the exit hook along with the temp folder', () => {
    const fakeImage = {
      toPNG: () => Buffer.from([0x89]),
      isTemplateImage: () => false,
    } as unknown as TrayImage;
    const before = process.listeners('exit').length;
    new Tray(fakeImage).destroy();
    expect(process.listeners('exit')).toHaveLength(before);
  });
});

describe('Tray forwarding', () => {
  test('setToolTip forwards to the backend instance', () => {
    new Tray('/tmp/icon.png').setToolTip('Hello');
    expect(created[0]?.toolTips).toEqual(['Hello']);
  });

  test('setTitle forwards to the backend instance', () => {
    new Tray('/tmp/icon.png').setTitle('Status');
    expect(created[0]?.titles).toEqual(['Status']);
  });

  test('setImage forwards to the backend instance', () => {
    new Tray('/tmp/icon.png').setImage('/tmp/other.png');
    expect(created[0]?.images).toEqual(['/tmp/other.png']);
  });

  test('setContextMenu hands the backend a menu that realizes to the given items', () => {
    const realized: string[][] = [];
    setMenuRealizerForTesting({
      realize: (items) => {
        realized.push(items.map((item) => item.label));
        return 7n;
      },
      setApplicationMenu: () => undefined,
    });
    try {
      const tray = new Tray('/tmp/icon.png');
      tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Quit' }]));
      const handed = created[0]?.menus[0] as { realize(): bigint };
      expect(handed.realize()).toBe(7n);
      expect(realized).toEqual([['Quit']]);
    } finally {
      setMenuRealizerForTesting(undefined);
    }
  });

  test('setContextMenu forwards null to clear the menu', () => {
    const tray = new Tray('/tmp/icon.png');
    tray.setContextMenu(null);
    expect(created[0]?.menus).toEqual([null]);
  });
});

describe('Tray click event', () => {
  test('emits click when the backend reports the status item was activated', () => {
    const tray = new Tray('/tmp/icon.png');
    let fired = 0;
    tray.on('click', () => {
      fired += 1;
    });
    created[0]?.click?.();
    expect(fired).toBe(1);
  });

  test("click carries an event and the icon's bounds, for positioning a menubar window", () => {
    const tray = new Tray('/tmp/icon.png');
    const instance = created[0] as FakeInstance;
    instance.getBounds = () => ({ x: 900, y: 0, width: 22, height: 24 });
    const seen: unknown[][] = [];
    tray.on('click', (...args: unknown[]) => seen.push(args));
    instance.click?.();
    expect(seen).toEqual([[{}, { x: 900, y: 0, width: 22, height: 24 }]]);
  });
});

describe('Tray.getBounds', () => {
  test("reads the backend's bounds while the icon lives", () => {
    const tray = new Tray('/tmp/icon.png');
    (created[0] as FakeInstance).getBounds = () => ({ x: 4, y: 5, width: 6, height: 7 });
    expect(tray.getBounds()).toEqual({ x: 4, y: 5, width: 6, height: 7 });
  });

  test('is all zeros where the platform cannot tell (Linux) and after destroy', () => {
    const linux = new Tray('/tmp/icon.png');
    expect(linux.getBounds()).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    const gone = new Tray('/tmp/icon.png');
    (created[1] as FakeInstance).getBounds = () => ({ x: 4, y: 5, width: 6, height: 7 });
    gone.destroy();
    expect(gone.getBounds()).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });
});

describe('Tray lifecycle', () => {
  test('destroy tears down the backend instance and flips isDestroyed', () => {
    const tray = new Tray('/tmp/icon.png');
    tray.destroy();
    expect(created[0]?.destroyed).toBe(true);
    expect(tray.isDestroyed()).toBe(true);
  });

  test('destroy is idempotent', () => {
    const tray = new Tray('/tmp/icon.png');
    tray.destroy();
    expect(() => tray.destroy()).not.toThrow();
    expect(tray.isDestroyed()).toBe(true);
  });

  test('forwarding methods are no-ops after destroy (do not throw)', () => {
    const tray = new Tray('/tmp/icon.png');
    tray.destroy();
    expect(() => tray.setToolTip('x')).not.toThrow();
    expect(() => tray.setTitle('x')).not.toThrow();
    expect(() => tray.setImage('/tmp/x.png')).not.toThrow();
    expect(() => tray.setContextMenu(null)).not.toThrow();
    expect(created[0]).toMatchObject({ toolTips: [], titles: [], images: [], menus: [] });
  });
});
