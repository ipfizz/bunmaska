---
title: "MenuItem"
description: "Construct items for native application and context menus in Bunmaska's main process - a flat, nearly immutable subset of Electron's MenuItem."
order: 8
---

A `MenuItem` is a single entry in a native menu - a normal command, a separator, a checkbox/radio toggle, or a submenu. In Bunmaska it is a plain value object: you build one from an options bag, hand it to a [`Menu`](/docs/api/menu), and the menu is realized into a native `NSMenu` (macOS), GTK menu (Linux), or Win32 `HMENU` (Windows). Unlike Electron, Bunmaska's `MenuItem` properties are **read-only**, except `checked` - you configure everything else at construction time.

## Class: MenuItem

Process: main

```ts
import { MenuItem } from 'bunmaska';
```

### `new MenuItem(options)`

`options` is an object with the following optional fields:

- `label` string - the visible text.
- `type` string - one of `'normal'`, `'separator'`, `'submenu'`, `'checkbox'`, `'radio'`. Defaults to `'submenu'` when a `submenu` is given, otherwise `'normal'`.
- `id` string - a stable id used by [`Menu.getMenuItemById`](/docs/api/menu#menugetmenuitembyidid).
- `enabled` boolean - defaults to `true`. A disabled item is greyed out and unclickable.
- `visible` boolean - defaults to `true`. `false` hides the item. On macOS its `accelerator` keeps working, as with Electron's default `acceleratorWorksWhenHidden`, so a hidden item can be a second shortcut (a hidden `zoomIn` on `CmdOrCtrl+=` is the usual one); Linux and Windows leave it out.
- `checked` boolean - defaults to `false`. Only meaningful for `'checkbox'` / `'radio'` items.
- `accelerator` string - a keyboard accelerator like `'CmdOrCtrl+Q'` (see the limitations note below).
- `role` [`MenuRole | MenuMacroRole`](#roles) - a predefined action. When set, the role supplies Electron's default label and accelerator and provides the native behavior; if both a `role` and a `click` are given, the role wins and the `click` runs only when the role has nothing to act on, as in Electron. Role names match case-insensitively; an unknown role gives a plain item with an empty label, as in Electron.
- `click` `(menuItem, window, event) => void` - called when the item is activated, with Electron's arguments: the item itself, then `window` (the focused `BrowserWindow`, or `undefined` when none is focused) and an empty `event` object. For a checkbox or radio item, `checked` has already been updated when it runs.
- `submenu` [`Menu`](/docs/api/menu) `| MenuItemOptions[]` - a child menu. A plain array is auto-converted via `Menu.buildFromTemplate`.

```ts
import { MenuItem, Menu } from 'bunmaska';

const item = new MenuItem({
  label: 'Save',
  accelerator: 'CmdOrCtrl+S',
  click: () => console.log('save'),
});

const menu = Menu.buildFromTemplate([item, { type: 'separator' }, { role: 'quit' }]);
Menu.setApplicationMenu(menu);
```

A `MenuItem` is rarely constructed by hand - most code passes plain option objects straight to `Menu.buildFromTemplate`, which wraps each one in a `MenuItem` for you. The explicit constructor is there when you want to hold onto a reference.

## Properties

All properties except `checked` are **read-only**: changing an item's label or enabled state means rebuilding the menu. (Electron lets you change `menuItem.enabled`, `menuItem.label` and friends at runtime; Bunmaska does not - yet.)

### `menuItem.label`

A `string` - the item's visible label. Empty string if neither a label nor a role default was supplied.

### `menuItem.type`

A `string` - the resolved item type (`'normal'`, `'separator'`, `'submenu'`, `'checkbox'`, or `'radio'`).

### `menuItem.id`

A `string | undefined` - the item's id, if one was given.

### `menuItem.enabled`

A `boolean` - whether the item is enabled.

### `menuItem.visible`

A `boolean` - whether the item shows (`true` unless you passed `visible: false`).

### `menuItem.checked`

A `boolean` - whether a `'checkbox'` / `'radio'` item renders a checkmark. Writable, and a click keeps it current the way Electron does: a checkbox flips, a radio item checks itself and unchecks the other radio items in its group (the run between separators). A value you assign yourself shows up the next time the menu is realized (`setApplicationMenu` or `popup`).

### `menuItem.accelerator`

A `string | undefined` - the item's accelerator. When a role is set and no explicit accelerator was passed, this is the role's default accelerator (e.g. `'CommandOrControl+Z'` for `undo`).

### `menuItem.role`

A [`MenuRole | MenuMacroRole`](#roles) `| undefined` - the item's role, in Electron's spelling whatever case you passed. A **macro role** (`editMenu`, `appMenu`, ...) keeps its role and is expanded into a real `'submenu'` item at construction time.

### `menuItem.click`

A `((menuItem, window, event) => void) | undefined` - the `click` you passed, if any. With a role, the role's action runs instead, and this only when the role has nothing to act on.

### `menuItem.submenu`

A [`Menu`](/docs/api/menu) `| undefined` - the child menu, if present.

```ts
import { MenuItem } from 'bunmaska';

const toggle = new MenuItem({ type: 'checkbox', label: 'Word Wrap', checked: true });

console.log(toggle.type); // 'checkbox'
console.log(toggle.checked); // true
console.log(toggle.label); // 'Word Wrap'
// toggle.label = 'Wrap'; // ✗ read-only - rebuild the menu instead
```

## Roles

Bunmaska takes every role Electron documents. A role gives an item Electron's default label (for example `Toggle Developer Tools`, `Actual Size`, `Quit MyApp`), accelerator, and behavior with no explicit `click`.

**Item-level roles** (`MenuRole`):

- Editing: `undo`, `redo`, `cut`, `copy`, `paste`, `pasteAndMatchStyle`, `delete`, `selectAll`.
- View: `reload`, `forceReload`, `toggleDevTools`, `resetZoom`, `zoomIn`, `zoomOut` - these act on the focused window's page, as in Electron.
- Window: `minimize`, `close`, `zoom`, `togglefullscreen`, `front`, `window`.
- App: `about`, `hide`, `hideOthers`, `unhide`, `services`, `quit`, `help`.
- macOS text and speech: `showSubstitutions`, `toggleSmartQuotes`, `toggleSmartDashes`, `toggleTextReplacement`, `toggleSpellChecker`, `startSpeaking`, `stopSpeaking`.
- macOS tabs and documents: `toggleTabBar`, `selectNextTab`, `selectPreviousTab`, `showAllTabs`, `mergeAllWindows`, `moveTabToNewWindow`, `recentDocuments`, `clearRecentDocuments`.

**Macro roles** (`MenuMacroRole`) - expand into Electron's standard submenu for the OS:

- `appMenu` - the app menu: About, Services, Hide, Hide Others, Show All, Quit.
- `fileMenu` - Close Window on macOS, Quit elsewhere.
- `editMenu` - undo/redo/cut/copy/paste/delete/select-all; on macOS also Paste and Match Style and the Substitutions and Speech submenus.
- `viewMenu` - Reload, Force Reload, Toggle Developer Tools, Actual Size, Zoom In, Zoom Out, Toggle Full Screen.
- `windowMenu` - Minimize and Zoom, then Bring All to Front on macOS or Close elsewhere.
- `shareMenu` - an empty "Share" submenu.

As in Electron, a `submenu` you pass alongside a macro role replaces the standard one, and a `label` renames it.

```ts
import { Menu } from 'bunmaska';

// Electron's own default template.
const menu = Menu.buildFromTemplate([
  { role: 'appMenu' },
  { role: 'fileMenu' },
  { role: 'editMenu' },
  { role: 'viewMenu' },
  { role: 'windowMenu' },
  { role: 'help', submenu: [{ label: 'Learn More', click: () => {} }] },
]);
Menu.setApplicationMenu(menu);
```

### Platform behavior of roles

- _macOS_ - every role works, as in Electron, except that `recentDocuments` and `shareMenu` stay empty (see below). Most map to AppKit's standard first-responder selector (e.g. `undo:`, `terminate:`, `arrangeInFront:`), routed up the responder chain so they behave like the native shortcut; the view roles run in JS. A `window`/`windowMenu` submenu lists the open windows, `help` gets AppKit's search field and `services` the Services items. `toggleSpellChecker` toggles WebKit's continuous spell checking. `quit` runs the full [`app.quit()`](/docs/api/app#appquitexitcode) sequence.
- _Linux_ - the editing roles, the window roles (`minimize`, `close`, `zoom`, `togglefullscreen`), the view roles, `about` (the about panel) and `quit` work from a menu **click**. The macOS-only roles (`hide`, `services`, `front`, the text, speech and tab roles, ...) are plain items that run their `click` if you gave one. No role gets a keyboard shortcut: accelerators are not bound on Linux.
- _Windows_ - the window roles act on the clicked window's frame, and the view roles and `quit` run as on Linux; `about` shows a message box with the app's name and version, as Electron does (Windows has no about panel), and never runs a `click`; the editing roles have no native command (they run their `click` if you gave one), and no accelerator table is installed.

## Not in Bunmaska (yet)

Bunmaska's `MenuItem` is a deliberately small, immutable subset of Electron's. Notable gaps versus Electron's reference:

- **Dynamic mutation** - every property except `checked` is read-only. Electron's "This property can be dynamically changed" for `label`, `enabled`, `checked`, `visible`, `icon`, etc. does not apply; to change an item you rebuild the menu.
- **`icon`** - no per-item icons (`NativeImage` / file path). The option is accepted and ignored.
- **`sublabel`, `toolTip`, `accessibilityLabel`** _macOS_ - none of the macOS text adornments are shown; `sublabel` and `toolTip` are accepted and ignored.
- **`commandId`, `menu`, `userAccelerator`** - no back-references from an item to its sequential id, owning menu, or user-assigned accelerator.
- **`registerAccelerator`, `acceleratorWorksWhenHidden`, `sharingItem`** - not supported; the first two are accepted and ignored (a hidden item's accelerator always works on macOS, Electron's default).
- **Click event details** - the signature matches Electron, but `event` is empty (no modifier keys, no `triggeredByAccelerator`).
- **`type: 'header'` / `'palette'`** (macOS 14+) - not in the supported `type` set.
- **`recentDocuments` and `shareMenu` contents** - `recentDocuments` is a plain "Open Recent" item that does nothing unless you give it a `submenu` (macOS does not fill it with your recent files), and `shareMenu` stays empty (there is no `sharingItem`).
- **Item placement options** - `before`, `after`, `beforeGroupContaining`, `afterGroupContaining` are accepted and ignored; ordering is purely the order items are appended.
- **Accelerators off macOS** - Linux and Windows neither bind an item's accelerator nor show it in the label. On macOS one key plus modifiers works, named keys (`F1`-`F24`, `Plus`, `Space`, the arrows, ...) included; key sequences are not parsed.
