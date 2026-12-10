# dsh-tray-restart

Add a **Restart** item to the DeepSeek Harness system tray menu.

DeepSeek Harness's tray menu currently offers only *Open* and *Quit*. This tool
adds a *Restart* row between them, so a full relaunch is one right-click away
instead of quit-then-relaunch-by-hand.

```
Tray icon → right-click
┌──────────────────┐
│ Open DeepSeek…   │
├──────────────────┤
│ Restart          │  ← added
├──────────────────┤
│ Quit DeepSeek…   │
└──────────────────┘
```

## Why this is not a plugin

The tray icon belongs to the **Electron main process** (`lib/main.js` of
`@deepseek-ai/dsh-desktop`). DSH plugins run either in the Host Node process or
in the browser renderer, and neither can reach `Tray`, `Menu`, or `app.relaunch()`.
There is no IPC channel for restarting the app either, so no Web plugin can
provide this behaviour.

This tool therefore patches the packaged shell directly, the same way other
desktop-shell tweaks work. It is deliberately conservative:

- it changes **one file** (`lib/main.js`) inside `resources/app.asar`;
- it **inserts** two small blocks and reuses the `restartApplication` string the
  shell already ships in all eight of its locales, so no locale table is edited;
- it keeps a **verified backup** before touching anything;
- `restore` returns the installation to a **byte-identical** original.

## Requirements

- DeepSeek Harness **Desktop** on Windows (the tray exists only on Windows).
- Node.js 20 or newer.
- The app must be **fully closed** while you run `apply`.

Tested against `@deepseek-ai/dsh-desktop` 0.2.2-rc.5.

## Usage

```sh
# 1. Look before you touch
node bin/dsh-tray-restart.js status --app "C:\Program Files\DeepSeek Harness\resources"

# 2. Close DeepSeek Harness completely (check the tray for a leftover icon)

# 3. Patch
node bin/dsh-tray-restart.js apply --app "C:\Program Files\DeepSeek Harness\resources"

# 4. Start DeepSeek Harness and right-click the tray icon
```

`--app` points at the directory that contains `app.asar`. When it is omitted the
tool searches the working directory, the executable's directory, and their
parents, and refuses to guess if more than one installation is found.

### Commands

| Command | Effect |
| --- | --- |
| `status` | Reports the installation, shell version, patch state, and backup. Read-only. |
| `apply` | Backs up `app.asar`, inserts the tray item, re-reads the archive to verify. |
| `restore` | Copies the backup back and verifies the hash. |
| `verify` | Re-reads the archive, checks the patch is present and reversible. |

Exit codes: `0` success, `1` failure, `2` `verify` found the patch missing.

## What the patch changes

Two insertions in `lib/main.js`:

```js
// 1. Tray context menu: a Restart row above Quit
{
  label: messages.restartApplication,
  click: () => {
    this.options.restart();
  }
},

// 2. DesktopTray options: the callback it calls
restart: () => {
  app.relaunch();
  quitWithoutConfirmation();
}
```

`quitWithoutConfirmation()` is the shell's own helper for "this must stop now,
the caller already decided". It sets the same skip flag the shell's crash-recovery
restart uses, so `Restart` does not ask the quit-confirmation question and does
not double-prompt when tasks are running.

The two anchors must each match **exactly once**. If a DSH build changes that
code, `apply` stops with `anchor for "…" not found` and leaves the archive
untouched rather than guessing.

## Safety

- **Backup.** `apply` copies `app.asar` to
  `<resources>/dsh-tray-restart-backups/app.asar.orig` and verifies the copy's
  SHA-256 before modifying anything.
- **Verification.** After writing, the tool re-reads the archive and confirms the
  patch is present. If that check fails it restores the backup automatically.
- **Reversibility.** The patch only inserts text, so `restore` reproduces the
  original file exactly; the test suite asserts this against a real archive.
- **Integrity records.** Electron validates a per-entry SHA-256 when it reads
  from an asar. `apply` recomputes the `integrity` block for the rewritten entry
  and shifts the `offset` of every following entry, so nothing else is disturbed.
- **In-place write.** The archive is written through the existing file handle
  rather than replaced by rename, which keeps working when another process still
  holds the file open.

## Limitations

- Windows only. The tray icon is created under `process.platform === "win32"`.
- A DSH update replaces `app.asar`, which removes the patch. Re-run `apply`
  afterwards; the tool detects the fresh archive and patches it again.
- The patch is keyed to the shell's current source layout. A release that
  rewrites the tray code makes `apply` fail safely instead of corrupting the app.
- Uninstalling DeepSeek Harness does not remove the backup directory; delete
  `<resources>/dsh-tray-restart-backups` yourself if you want it gone.

## Development

```sh
npm test          # unit tests plus a real-archive test when DSH_APP_DIR is set
npm run check     # syntax-check every source file
DSH_APP_DIR="C:\Program Files\DeepSeek Harness\resources" npm test
```

The real-archive test copies the installation's `app.asar` to a temporary
directory, patches the copy, and verifies that reversing the patch reproduces
the original bytes. It never touches the installation.

### Layout

| Path | Purpose |
| --- | --- |
| `bin/dsh-tray-restart.js` | CLI: `status`, `apply`, `restore`, `verify`. |
| `src/asar.js` | ASAR reader/writer: header parsing, entry replacement, integrity. |
| `src/patch.js` | The two edits, their anchors, and the reverse operation. |
| `src/locate.js` | Finds `resources/app.asar`. |
| `test/asar.test.js` | Fixture tests and the real-archive round trip. |

## License

MIT. See [LICENSE](LICENSE).
