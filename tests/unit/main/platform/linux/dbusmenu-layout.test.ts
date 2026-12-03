import { describe, expect, test } from 'bun:test';
import {
  buildMenuLayout,
  menuItemProperties,
} from '../../../../../src/main/platform/linux/dbusmenu-layout';
import type { NativeMenuItemSpec } from '../../../../../src/main/platform/services';

const item = (label: string, extra: Partial<NativeMenuItemSpec> = {}): NativeMenuItemSpec => ({
  label,
  type: 'normal',
  enabled: true,
  ...extra,
});

describe('buildMenuLayout', () => {
  test('numbers items depth-first under root 0 and leaves hidden items out', () => {
    const layout = buildMenuLayout([
      item('Open'),
      item('Debug', { visible: false }),
      item('More', { type: 'submenu', submenu: [item('A'), item('B')] }),
    ]);
    expect(layout.get(0)?.children).toEqual([1, 2]);
    expect(layout.get(2)?.children).toEqual([3, 4]);
    expect([1, 2, 3, 4].map((id) => layout.get(id)?.spec?.label)).toEqual([
      'Open',
      'More',
      'A',
      'B',
    ]);
  });
});

describe('menuItemProperties', () => {
  test("shows a check mark from the item's live state, not the snapshot it was built with", () => {
    const layout = buildMenuLayout([
      item('Wrap', { type: 'checkbox', checked: false, isChecked: () => true }),
      item('Small', { type: 'radio', checked: true, isChecked: () => false }),
    ]);
    const toggle = (id: number) => {
      const node = layout.get(id);
      const properties = node === undefined ? new Map() : menuItemProperties(node);
      return [properties.get('toggle-type')?.value, properties.get('toggle-state')?.value];
    };
    expect(toggle(1)).toEqual(['checkmark', 1]);
    expect(toggle(2)).toEqual(['radio', 0]);
  });

  test('marks the root and submenus as parents, and a separator by its type alone', () => {
    const layout = buildMenuLayout([
      item('&File', { type: 'submenu', submenu: [] }),
      item('', { type: 'separator' }),
    ]);
    const properties = (id: number) => {
      const node = layout.get(id);
      return node === undefined ? {} : Object.fromEntries(menuItemProperties(node));
    };
    expect(properties(0)).toEqual({ 'children-display': { type: 's', value: 'submenu' } });
    expect(properties(1)).toMatchObject({
      label: { type: 's', value: '_File' },
      'children-display': { type: 's', value: 'submenu' },
    });
    expect(properties(2)).toEqual({ type: { type: 's', value: 'separator' } });
  });
});
