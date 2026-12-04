---
title: "dialog"
description: "Native open/save/message/error dialogs for the Bunmaska main process, backed by Cocoa NSAlert/NSOpenPanel on macOS, GtkAlertDialog/GtkFileDialog on Linux, and MessageBoxW/GetOpenFileNameW on Windows."
order: 9
---

The `dialog` module displays native system dialogs for opening and saving files and showing message and error boxes. It is a main-process module, backed by `NSAlert`/`NSOpenPanel`/`NSSavePanel` on macOS, `GtkAlertDialog`/`GtkFileDialog` on Linux, and `MessageBoxW` + `GetOpenFileNameW`/`GetSaveFileNameW` + `SHBrowseForFolderW` on Windows.

Process: Main

Each dialog comes in Electron's two forms: a Promise-returning method, and a `*Sync` twin that blocks the main process until the user answers. Prefer the Promise form; use the `*Sync` form where the answer must arrive before your code returns, such as a `close` listener that may call `event.preventDefault()`. On Linux the `*Sync` forms run a nested GTK main loop until the dialog answers, as Electron's `gtk_dialog_run` did; your other timers and IPC wait until then.

Each method also accepts Electron's optional leading window - `dialog.showOpenDialog(win, options)`. On macOS the dialog then attaches to that window as a sheet, as in Electron. On Windows the dialog is modal to that window, which stays disabled until it closes, as in Electron. Linux still opens it as a separate window.

Whether the main process keeps running while a dialog is up follows Electron on macOS:

- A Promise form with a window shows a sheet, and an open or save panel without one is a separate, modeless panel. Your timers, I/O and IPC keep running until the user answers.
- `showErrorBox` and every `*Sync` form run AppKit's modal loop, so the main process waits until the box closes, as in Electron.
- A Promise-form `showMessageBox` with no visible window (none passed, or one that is hidden or minimized, whose sheet nobody could answer) runs app-modal too, and that pauses the main process until the user answers: timers, IPC and signal handlers wait. Electron keeps running there. Pass a visible window to get a sheet, which does not block.
- On Windows every dialog blocks the main process until it closes. A file dialog that fails, rather than being cancelled, rejects with an `FFIError` (the `*Sync` form throws) instead of answering `canceled`. Without a window it is modal to the app's active window (a message box with none disables all of them), so a click in the page can't open a second dialog inside the first.

```ts
import { dialog } from 'bunmaska';

const { canceled, filePaths } = await dialog.showOpenDialog({
  properties: ['openFile', 'multiSelections'],
});
console.log(canceled, filePaths);
```

## Methods

### `dialog.showOpenDialog([options])`

* `options` Object (optional)
  * `title` string (optional) - The panel's title (macOS, Linux and Windows; Linux and Windows otherwise keep their own, and the Windows folder picker shows it above its folder tree).
  * `defaultPath` string (optional) - The directory the panel opens in (a file path opens its folder). Honoured everywhere except the Windows folder picker.
  * `buttonLabel` string (optional) - The confirm button's label (macOS and Linux).
  * `filters` [FileFilter[]](#filefilter) (optional) - File-type filters; the selectable extensions are the union of every filter's `extensions`, and any file once a filter holds `'*'`.
  * `properties` string[] (optional) - Defaults to `['openFile']`. Supported values: `openFile`, `openDirectory`, `multiSelections`, `showHiddenFiles` (macOS and Windows), on macOS `createDirectory`, `noResolveAliases` and `treatPackageAsDirectory`, and on Windows `promptToCreate` (a name that does not exist is returned after the dialog asks) and `dontAddToRecent`. Linux and Windows cannot pick files and folders in one dialog, so there `openDirectory` wins over `openFile`, as in Electron; the Windows folder picker returns a single folder.
  * `message` string (optional) _macOS_ - Text shown above the panel's fields.

Returns `Promise<Object>`:

* `canceled` boolean - `true` if no path was chosen (the dialog was dismissed).
* `filePaths` string[] - The chosen paths. Empty when canceled.

Shows a file/directory open panel. Note that `canceled` here is derived purely from whether the result is empty - there is no separate "user pressed Cancel" signal, so selecting nothing and cancelling look the same.

```ts
import { dialog } from 'bunmaska';

const result = await dialog.showOpenDialog({
  properties: ['openFile'],
  filters: [
    { name: 'Images', extensions: ['jpg', 'png', 'gif'] },
    { name: 'All Files', extensions: ['*'] },
  ],
});

if (!result.canceled) {
  console.log('You picked:', result.filePaths[0]);
}
```

### `dialog.showOpenDialogSync([options])`

* `options` Object (optional) - The same as [`showOpenDialog`](#dialogshowopendialogoptions).

Returns `string[] | undefined` - the chosen paths, or `undefined` when the dialog is canceled.

```ts
import { dialog } from 'bunmaska';

const [file] = dialog.showOpenDialogSync({ properties: ['openFile'] }) ?? [];
```

### `dialog.showSaveDialog([options])`

* `options` Object (optional)
  * `title` string (optional) - The panel's title (macOS, Linux and Windows; Linux and Windows otherwise keep their own).
  * `defaultPath` string (optional) - A file name, a full file path, or a folder to open in, as in Electron. Windows takes a name or a full file path, but not a bare folder.
  * `buttonLabel` string (optional) - The confirm button's label (macOS and Linux).
  * `filters` [FileFilter[]](#filefilter) (optional) - File-type filters; the allowed extensions are the union of every filter's `extensions`, and any file once a filter holds `'*'`. On Windows a name typed without an extension gets the first filter's first extension, as in Electron.
  * `message` string (optional) _macOS_ - Text shown above the panel's fields.
  * `nameFieldLabel` string (optional) _macOS_ - The label in front of the file name field.
  * `showsTagField` boolean (optional) _macOS_ - `false` hides the tags field. Defaults to `true`.
  * `properties` string[] (optional) - `showHiddenFiles` on macOS and Windows, `dontAddToRecent` on Windows, and on macOS `createDirectory` and `treatPackageAsDirectory`.

Returns `Promise<Object>`:

* `canceled` boolean - `true` if the dialog was dismissed without a path.
* `filePath` string - The chosen path. Empty string when canceled.

Shows a save panel and resolves with the destination path the user picked.

```ts
import { dialog } from 'bunmaska';

const { canceled, filePath } = await dialog.showSaveDialog({
  defaultPath: 'untitled.txt',
  filters: [{ name: 'Text', extensions: ['txt'] }],
});

if (!canceled) {
  await Bun.write(filePath, 'hello from bunmaska');
}
```

### `dialog.showSaveDialogSync([options])`

* `options` Object (optional) - The same as [`showSaveDialog`](#dialogshowsavedialogoptions).

Returns `string` - the chosen path, or `''` when the dialog is canceled.

### `dialog.showMessageBox(options)`

* `options` Object
  * `message` string - Content of the message box.
  * `detail` string (optional) - Extra information shown below the message.
  * `buttons` string[] (optional) - Button labels. Defaults to `['OK']`. _Windows caveat:_ custom labels are approximated to the nearest native `MessageBoxW` button set (OK, OK/Cancel, Yes/No or Yes/No/Cancel) rather than rendered verbatim, so a fourth button onward can never be chosen.
  * `defaultId` Integer (optional) - The index of the button Return picks. Unset, it is the first button on macOS and Windows, and none on Linux, as in Electron.
  * `cancelId` Integer (optional) - The index of the button Esc picks, also the answer when the box is dismissed. Defaults to Electron's rule: the first button labelled "Cancel" or "No" (any case), else `1` when `defaultId` is `0`, else `0`. _Windows caveat:_ with two buttons Esc works only when `cancelId` is the second button or a "Cancel"/"No" label (the box then shows OK/Cancel); otherwise it shows Yes/No and Esc does nothing.
  * `type` string (optional) - One of `none`, `info`, `error`, `question`, `warning`. Styles the `NSAlert` icon on macOS, where `warning` and `error` look alike, as in Electron. On Windows it picks the matching `MessageBoxW` icon. _Linux_ has no severity concept on `GtkAlertDialog`, so `type` is a no-op there.
  * `title` string (optional) - The box's window title. A macOS alert has no title bar, so it shows none, as in Electron; GTK's alert dialog has none either, so Linux shows none. Windows leaves the title bar empty without one, where Electron shows the app's name.
  * `checkboxLabel` string (optional) _macOS_ - Adds a checkbox under the text.
  * `checkboxChecked` boolean (optional) _macOS_ - The checkbox's initial state. Passing `true` without a `checkboxLabel` rejects with a `TypeError`, as in Electron.
  * `icon` NativeImage | string (optional) _macOS_ - Shown in place of the app icon.
  * `textWidth` Integer (optional) _macOS_ - The width of the text in points.
  * `normalizeAccessKeys` boolean (optional) - Reads `&` in button labels as an access key, as Electron does: it is removed on macOS and becomes GTK's `_` on Linux (`&&` is a literal `&`).
  * `signal` AbortSignal (optional) - Closes the box as if it was cancelled: on macOS for a box attached to a window, as in Electron, on Linux for any box, and not yet on Windows. A signal aborted before the call answers `cancelId` at once.

Returns `Promise<Object>`:

* `response` number - The index of the clicked button.
* `checkboxChecked` boolean - The checkbox's state when the box closed; `false` without one. Linux and Windows show no checkbox (GTK's alert dialog and `MessageBoxW` have none), so they answer the `checkboxChecked` you passed.

Shows a message box and resolves with the index of the button the user clicked. Set `defaultId` and `cancelId` on a destructive question, so a reflexive Return or Esc picks the safe button.

```ts
import { dialog } from 'bunmaska';

const { response } = await dialog.showMessageBox({
  type: 'question',
  message: 'Discard unsaved changes?',
  detail: 'This cannot be undone.',
  buttons: ['Cancel', 'Discard'],
});

if (response === 1) {
  // user clicked "Discard"
}
```

### `dialog.showMessageBoxSync(options)`

* `options` Object - The same as [`showMessageBox`](#dialogshowmessageboxoptions), without `signal`, `checkboxLabel` and `checkboxChecked`.

Returns `Integer` - the index of the clicked button.

Electron's close guard works as written: the listener decides before it returns.

```ts
import { dialog } from 'bunmaska';

win.on('close', (event) => {
  const choice = dialog.showMessageBoxSync(win, {
    type: 'question',
    message: 'Discard unsaved changes?',
    buttons: ['Discard', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
  });
  if (choice === 1) {
    event.preventDefault();
  }
});
```

### `dialog.showErrorBox(title, content)`

* `title` string - The title / headline of the error.
* `content` string - The body text of the error.

Returns `void`.

Displays an error-styled alert. On macOS and Windows it blocks the main process until the user closes it, as Electron's does; on _Linux_ the dialog is shown asynchronously and the call returns immediately. There is no special pre-`ready` / stderr fallback: it always goes through the same native backend, and if that fails the failure is logged rather than thrown.

```ts
import { dialog } from 'bunmaska';

dialog.showErrorBox('Export failed', 'Could not write to the selected folder.');
```

## Structures

### FileFilter

* `name` string - The label shown for this filter group.
* `extensions` string[] - Allowed extensions, without dots or wildcards (e.g. `'png'`, not `'.png'` or `'*.png'`). Use `'*'` to mean "any file".

Bunmaska flattens all of a dialog's filters into a single deduped extension list and passes that to the native panel - it does not render a per-group filter dropdown the way Electron does. A filter list that contains a `'*'` group (Electron's usual `{ name: 'All Files', extensions: ['*'] }`) allows every file, since the union with "any file" is any file.

## Not in Bunmaska (yet)

The following Electron `dialog` members are not implemented in the Bunmaska source:

- **`showCertificateTrustDialog`** - no certificate trust/import dialog.
- **A parent window on Linux** - Linux accepts the leading `BrowserWindow` but opens the dialog as a separate window. `setSheetOffset` is not implemented.
- **macOS security-scoped bookmarks** - `securityScopedBookmarks` is accepted, but no `bookmarks`/`bookmark` fields are returned.
- **Options Linux and Windows do not map yet** - on Windows `buttonLabel` and a message box's checkbox, which its legacy dialogs lack, and `noLink` (the box always shows plain buttons); on Linux `showHiddenFiles` (GTK's own Ctrl+H toggle), a message box's `title` and checkbox, and `showOverwriteConfirmation` (GTK always asks). They are accepted and ignored.
- **Per-filter file-type dropdown** - filters are merged into one flat extension list rather than presented as selectable groups. On macOS a multi-part extension such as `tar.gz` allows its last part (`gz`), as in Electron.
