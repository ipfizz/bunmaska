import { describe, expect, test } from 'bun:test';
import { configChannel, rendererOutDir, validateConfig } from '../../../src/common/config-schema';
import { BunmaskaError, InvalidArgumentError } from '../../../src/common/errors';

describe('validateConfig engine field', () => {
  test('omits engine when absent (default = system behaviour, no key)', () => {
    expect(validateConfig({ name: 'A' })).toEqual({ name: 'A' });
  });

  test('accepts engine.webkit as a full id', () => {
    const id = 'webkitgtk-6.0-2.52.4-bunmaska1-linux-x64';
    expect(validateConfig({ engine: { webkit: id } })).toEqual({ engine: { webkit: id } });
  });

  test("accepts engine.webkit = 'system' and a bare upstream version", () => {
    expect(validateConfig({ engine: { webkit: 'system' } })).toEqual({
      engine: { webkit: 'system' },
    });
    expect(validateConfig({ engine: { webkit: '2.52.4' } })).toEqual({
      engine: { webkit: '2.52.4' },
    });
  });

  test('accepts engine.embed boolean', () => {
    expect(validateConfig({ engine: { embed: true } })).toEqual({ engine: { embed: true } });
  });

  test('drops an empty engine object to an empty object', () => {
    expect(validateConfig({ engine: {} })).toEqual({ engine: {} });
  });

  test('rejects a non-object engine', () => {
    expect(() => validateConfig({ engine: 'system' })).toThrow(InvalidArgumentError);
  });

  test('rejects a non-string engine.webkit', () => {
    expect(() => validateConfig({ engine: { webkit: 6 } })).toThrow(InvalidArgumentError);
  });

  test('rejects a non-boolean engine.embed', () => {
    expect(() => validateConfig({ engine: { embed: 'yes' } })).toThrow(InvalidArgumentError);
  });

  test('accepts a self-hosted engine.feed { url, publicKey }', () => {
    const cfg = {
      engine: {
        feed: { url: 'https://engines.example/', publicKey: '-----BEGIN PUBLIC KEY-----' },
      },
    };
    expect(validateConfig(cfg)).toEqual(cfg);
  });

  test('accepts engine.feed with just a url', () => {
    expect(validateConfig({ engine: { feed: { url: 'https://e.example/' } } })).toEqual({
      engine: { feed: { url: 'https://e.example/' } },
    });
  });

  test('rejects a non-object engine.feed and a non-string feed.url', () => {
    expect(() => validateConfig({ engine: { feed: 'https://e' } })).toThrow(InvalidArgumentError);
    expect(() => validateConfig({ engine: { feed: { url: 5 } } })).toThrow(InvalidArgumentError);
  });
});

describe('validateConfig strictness', () => {
  test('rejects an unknown key at any level, naming its path', () => {
    expect(() => validateConfig({ engin: {} })).toThrow(/unknown key "engin"/);
    expect(() => validateConfig({ engine: { webKit: 'system' } })).toThrow(
      /unknown key "engine.webKit"/,
    );
    expect(() => validateConfig({ engine: { feed: { key: 'k' } } })).toThrow(
      /unknown key "engine.feed.key"/,
    );
    expect(() => validateConfig({ updates: { chanel: 'beta' } })).toThrow(
      /unknown key "updates.chanel"/,
    );
    expect(() => validateConfig({ renderer: { entry: 'a.tsx', outdir: 'build' } })).toThrow(
      /unknown key "renderer.outdir"/,
    );
  });

  test('keeps a preload list and rejects anything but an array of strings', () => {
    expect(validateConfig({ preload: ['src/bridge.js'] }).preload).toEqual(['src/bridge.js']);
    expect(() => validateConfig({ preload: 'src/bridge.js' })).toThrow(
      /"preload" must be an array of strings/,
    );
  });

  test('rejects an array where an object is expected', () => {
    expect(() => validateConfig([])).toThrow(/config must be an object/);
    expect(() => validateConfig({ engine: [] })).toThrow(/"engine" must be an object/);
    expect(() => validateConfig({ renderer: ['a.tsx'] })).toThrow(/"renderer" must be an object/);
  });

  test('rejects an engine.webkit pin that is not system, a version, or a full id', () => {
    expect(() => validateConfig({ engine: { webkit: 'webkit-typo' } })).toThrow(
      /"engine.webkit".*webkit-typo/,
    );
    expect(() => validateConfig({ engine: { webkit: 'latest' } })).toThrow(/"engine.webkit"/);
  });
});

describe('validateConfig renderer field', () => {
  test('accepts entry, outDir and copy', () => {
    const renderer = { entry: 'src/main.tsx', outDir: 'out', copy: ['index.html'] };
    expect(validateConfig({ renderer })).toEqual({ renderer });
  });

  test('requires renderer.entry and a string array for renderer.copy', () => {
    expect(() => validateConfig({ renderer: {} })).toThrow(/"renderer.entry" is required/);
    expect(() => validateConfig({ renderer: { entry: 'a', copy: [1] } })).toThrow(
      /"renderer.copy" must be an array of strings/,
    );
  });
});

describe('validateConfig assets block', () => {
  test('accepts include and exclude globs', () => {
    const assets = { include: ['src/data/*.sqlite'], exclude: ['src/fixtures/**'] };
    expect(validateConfig({ assets })).toEqual({ assets });
  });

  test('rejects globs that are not an array of strings', () => {
    expect(() => validateConfig({ assets: { include: 'src/**' } })).toThrow('assets.include');
  });
});

describe('validateConfig', () => {
  test('accepts and copies known string fields', () => {
    const config = validateConfig({
      name: 'My App',
      id: 'com.example.app',
      entry: 'src/main.ts',
      icon: 'icon.png',
    });
    expect(config).toEqual({
      name: 'My App',
      id: 'com.example.app',
      entry: 'src/main.ts',
      icon: 'icon.png',
    });
  });

  test('accepts a nested updates object', () => {
    const config = validateConfig({ updates: { url: 'https://x/y', channel: 'canary' } });
    expect(config.updates).toEqual({ url: 'https://x/y', channel: 'canary' });
  });

  test('returns an empty config for {}', () => {
    expect(validateConfig({})).toEqual({});
  });

  test('rejects a non-object config', () => {
    expect(() => validateConfig(null)).toThrow(BunmaskaError);
    expect(() => validateConfig('nope')).toThrow(/must be an object/);
  });

  test('rejects a non-string field naming it', () => {
    expect(() => validateConfig({ name: 42 })).toThrow(/"name" must be a string/);
    expect(() => validateConfig({ updates: { url: 5 } })).toThrow(/"updates.url" must be a string/);
  });

  test('rejects a non-object updates', () => {
    expect(() => validateConfig({ updates: 'x' })).toThrow(/"updates" must be an object/);
  });
});

describe('configChannel', () => {
  test('defaults to stable', () => {
    expect(configChannel({})).toBe('stable');
  });

  test('uses the configured channel', () => {
    expect(configChannel({ updates: { channel: 'canary' } })).toBe('canary');
  });
});

describe('rendererOutDir', () => {
  test('defaults to dist/renderer', () => {
    expect(rendererOutDir({ entry: 'src/renderer/main.ts' })).toBe('dist/renderer');
    expect(rendererOutDir({ entry: 'e', outDir: 'out/r' })).toBe('out/r');
  });
});
