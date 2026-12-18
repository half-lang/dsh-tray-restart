# dsh-tray-restart

A DeepSeek Harness bundle that adds a **Restart** item to the system tray menu.

DeepSeek Harness's tray menu offers only *Open* and *Quit*. This bundle adds a
*Restart* row between them, so a full relaunch is one right-click away.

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

## Install

Install the bundle from **Settings → Plugins**, or from a shell:

```sh
dsh plugin install dsh-tray-restart
```

Then, in any session:

```
/tray-restart apply
```

Quit DeepSeek Harness completely, start it again, and right-click the tray icon.
The bundle also adds **Settings → Tray restart**, which explains the patch and
shows the same commands.

## Supported DSH versions

`engines.dsh` is `^0.2.2-rc.5 || ^0.3.0-rc.2`: the two shell layouts whose tray
code has been checked, with both patch anchors matching exactly once in each.
DSH refuses any other release with `incompatible-version` instead of applying a
patch that was never verified against it. Widening the range is a one-line change
once a new release's anchors have been re-checked.

## Applying automatically

Every DSH update replaces `app.asar`, which removes the patch. Rather than
remembering to re-run the command, turn automatic apply on once:

```
/tray-restart auto on
```

From then on the bundle checks the archive a few seconds after startup and
re-applies the patch whenever it is missing — including the first start after an
update. It is **off by default**, because it edits files in the installation
directory without asking each time. `/tray-restart auto off` turns it off again,
and `/tray-restart status` reports the current setting.

Two properties make writing to a running installation safe:

- **The write appends.** The patched `lib/main.js` is copied to the end of the
  archive and only that one entry is repointed. Every other entry keeps its exact
  file position, so the running DSH process — which cached the archive header at
  startup — still reads every other file from the offset it already knows.
- **A backup belongs to one build.** The archive hash is recorded beside the
  backup. After an update the old backup no longer matches, so it is discarded
  and replaced instead of being restored over the new build.

What it cannot do is make the row appear immediately. The tray menu is built once
during startup, so the new row is there on the *next* start either way.

## Why a bundle patches the shell

The tray icon is created by the **Electron main process**
(`lib/main.js` of `@deepseek-ai/dsh-desktop`). A DSH plugin runs in the Host Node
process or in the browser renderer, and neither can reach `Tray`, `Menu`, or
`app.relaunch()`; the shell also exposes no IPC channel for restarting the app.

So the menu row cannot be created at runtime by any plugin. What this bundle does
is manage a small, verified patch to the packaged `resources/app.asar`:

- it changes **one file** (`lib/main.js`) inside the archive;
- it **inserts** two blocks and reuses the `restartApplication` string the shell
  already ships in all eight of its locales, so no locale table is edited;
- it keeps a **verified backup** before touching anything;
- `restore` returns the installation to a **byte-identical** original.

The Host half runs the patch; the Client half documents it in Settings. That
split is honest about the mechanism: the plugin cannot toggle the tray row the
way a preference would, so it does not pretend to.

## Commands

Available as `/tray-restart` in any session, and as a CLI for when the app cannot
be started.

| Command | Effect |
| --- | --- |
| `status` | Reports the installation, archive size, patch state, and backup. Read-only. The CLI also prints the shell version. |
| `apply` | Backs up `app.asar`, inserts the tray item, re-reads the archive to verify. |
| `restore` | Copies the backup back and verifies the hash. |
| `auto on` / `auto off` | Persists the automatic-apply switch used by later starts. |
| `verify` | CLI only. Re-reads the archive, checks the patch is present and reversible. |

The CLI takes the same subcommands:

```sh
node bin/dsh-tray-restart.js status --app "C:\Program Files\DeepSeek Harness\resources"
node bin/dsh-tray-restart.js apply  --app "C:\Program Files\DeepSeek Harness\resources"
node bin/dsh-tray-restart.js restore --app "C:\Program Files\DeepSeek Harness\resources"
```

`--app` points at the directory that contains `app.asar`. When it is omitted the
tool searches the working directory, `DSH_INSTALL_DIR`, the executable's
directory, and their parents, and refuses to guess if it finds more than one.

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
restart uses, so *Restart* does not ask the quit-confirmation question and does
not double-prompt when tasks are running.

The two anchors must each match **exactly once**. If a DSH build changes that
code, `apply` stops with `anchor for "…" not found` and leaves the archive
untouched rather than guessing.

## Safety

- **Backup.** `apply` copies `app.asar` to
  `<resources>/dsh-tray-restart-backups/app.asar.orig` and verifies the copy's
  SHA-256 before modifying anything.
- **Build-bound backup.** `backup.json` beside the backup records the original and
  patched archive hashes. After a DSH update the old backup no longer matches, so
  it is discarded instead of being restored over the newer build.
- **Verification.** After writing, the tool re-reads the archive and confirms the
  patch is present. If that check fails it restores the backup automatically.
- **Reversibility.** The patch only inserts text, so `restore` reproduces the
  original file exactly; the test suite asserts this against a real archive.
- **Integrity records.** Electron validates a per-entry SHA-256 when it reads
  from an asar. `apply` recomputes the `integrity` block for the rewritten entry
  and repoints only that entry, so every other integrity record stays valid.
- **In-place write.** The archive is written through the existing file handle
  rather than replaced by rename, which keeps working when another process still
  holds the file open.

## Limitations

- Windows only. The tray icon is created under `process.platform === "win32"`.
- The row appears after one restart. The patch cannot take effect in the process
  that is already running, because that process has already read `app.asar`.
- A DSH update replaces `app.asar`, which removes the patch. Run
  `/tray-restart apply` again afterwards; the tool detects the fresh archive.
- The patch is keyed to the shell's current source layout. A release that
  rewrites the tray code makes `apply` fail safely instead of corrupting the app.
- Uninstalling the bundle does not remove the backup directory; delete
  `<resources>/dsh-tray-restart-backups` yourself if you want it gone.

## Development

```sh
npm test          # unit tests plus a real-archive test when DSH_APP_DIR is set
npm run check     # syntax-check every source file
DSH_APP_DIR="C:\Program Files\DeepSeek Harness\resources" npm test
```

The suite covers the archive writer on synthetic fixtures, the bundle manifest
contract (`dsh.bundle`, patch row, exports, locales, icon, detail document), the
Host command registration, and a round trip against a real installation's
`app.asar` copied into a temporary directory. It never modifies the installation.

### Layout

| Path | Purpose |
| --- | --- |
| `index.js` | Host half: registers `/tray-restart`. |
| `client.js` | Browser half: the Settings → Tray restart page. |
| `lib/asar.js` | ASAR reader/writer: header parsing, entry replacement, integrity. |
| `lib/patch.js` | The two edits, their anchors, and the reverse operation. |
| `lib/locate.js` | Finds `resources/app.asar`. |
| `bin/dsh-tray-restart.js` | CLI: `status`, `apply`, `restore`, `verify`. |
| `test/asar.test.js` | Archive writer and real-archive round trip. |
| `test/bundle.test.js` | Bundle contract and Host command registration. |

## License

MIT. See [LICENSE](LICENSE).
