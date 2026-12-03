import { describe, expect, test } from 'bun:test';
import { prefersDark } from '../../../../../src/main/platform/linux/gtk-native-theme';

describe('prefersDark', () => {
  test("follows the settings portal's color-scheme over every GTK hint", () => {
    expect(prefersDark({ colorScheme: 1, preferDark: false, themeName: 'Adwaita' })).toBe(true);
    expect(prefersDark({ colorScheme: 2, preferDark: true, themeName: 'Adwaita-dark' })).toBe(
      false,
    );
  });

  test('falls back to prefer-dark or a -dark theme without a portal preference', () => {
    expect(prefersDark({ colorScheme: 0, preferDark: true, themeName: 'Adwaita' })).toBe(true);
    expect(prefersDark({ colorScheme: null, preferDark: false, themeName: 'Yaru-dark' })).toBe(
      true,
    );
    expect(prefersDark({ colorScheme: null, preferDark: false, themeName: 'Breeze' })).toBe(false);
  });
});
