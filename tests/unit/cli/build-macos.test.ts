import { describe, expect, test } from 'bun:test';
import { appBundleLayout, defaultBundleId } from '../../../src/cli/build-macos';

describe('defaultBundleId', () => {
  test('namespaces the slug under com.bunmaska', () => {
    expect(defaultBundleId('My App')).toBe('com.bunmaska.my-app');
  });

  test('refuses a name with no Latin letters, which every such app would share', () => {
    expect(() => defaultBundleId('Заметки')).toThrow(/--id/);
  });
});

describe('appBundleLayout', () => {
  const layout = appBundleLayout('/tmp/out', 'My App');

  test('roots the bundle at <out>/<Name>.app', () => {
    expect(layout.appDir).toBe('/tmp/out/My App.app');
    expect(layout.contentsDir).toBe('/tmp/out/My App.app/Contents');
  });

  test('places the executable under Contents/MacOS/<Name>', () => {
    expect(layout.macosDir).toBe('/tmp/out/My App.app/Contents/MacOS');
    expect(layout.executablePath).toBe('/tmp/out/My App.app/Contents/MacOS/My App');
  });

  test('places Info.plist and Resources under Contents', () => {
    expect(layout.infoPlistPath).toBe('/tmp/out/My App.app/Contents/Info.plist');
    expect(layout.resourcesDir).toBe('/tmp/out/My App.app/Contents/Resources');
  });

  test('names the icon Resources/<Name>.icns', () => {
    expect(layout.iconPath).toBe('/tmp/out/My App.app/Contents/Resources/My App.icns');
    expect(layout.iconFileName).toBe('My App.icns');
  });
});
