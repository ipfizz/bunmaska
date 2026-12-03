import { describe, expect, test } from 'bun:test';
import { displayId } from '../../../../../src/main/platform/linux/gdk-screen';

describe('displayId', () => {
  test('follows the connector, not the list position, so unplugging one keeps the others', () => {
    expect(displayId('HDMI-A-1', 1)).toBe(displayId('HDMI-A-1', 0));
    expect(displayId('HDMI-A-1', 0)).not.toBe(displayId('eDP-1', 0));
  });

  test('falls back to the list position without a connector', () => {
    expect(displayId(null, 2)).toBe(displayId(null, 2));
    expect(displayId(null, 2)).not.toBe(displayId(null, 3));
  });
});
