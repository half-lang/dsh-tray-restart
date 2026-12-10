#!/usr/bin/env node
/**
 * dsh-tray-restart — add a "Restart" item to the DeepSeek Harness tray menu.
 *
 * The tray icon of the DSH desktop app is owned by the Electron main process,
 * so no Web plugin can add a row to it. This tool edits the packaged shell
 * (`resources/app.asar`) in place, keeping a verified backup so `restore`
 * always returns the installation to its exact previous state.
 *
 * Commands:
 *   status   Report whether the installation is found and whether it is patched.
 *   apply    Back up app.asar, then add the tray "Restart" item.
 *   restore  Put the original app.asar back from the backup.
 *   verify   Re-read the archive and check the patch is present and consistent.
 */

import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { getEntry, listEntries, readArchive, readEntry, replaceEntry } from '../src/asar.js';
import { EDITS, isPatched, patchText, unpatchText } from '../src/patch.js';
import { findInstallations, requireInstallation } from '../src/locate.js';

const TARGET_ENTRY = 'lib/main.js';
const BACKUP_DIR_NAME = 'dsh-tray-restart-backups';
const HERE = dirname(fileURLToPath(import.meta.url));
const TOOL_ROOT = resolve(HERE, '..');

/** Where backups for one installation live. */
function backupDir(resourcesDir) {
  return join(resourcesDir, BACKUP_DIR_NAME);
}

/** Stable name for this installation's backup file. */
function backupPath(resourcesDir) {
  return join(backupDir(resourcesDir), 'app.asar.orig');
}

/** Print a line of human-readable output. */
function say(message) {
  process.stdout.write(`${message}\n`);
}

/** Hash a file so a backup can be proven byte-identical. */
async function sha256File(path) {
  const buffer = await readFile(path);
  return createHash('sha256').update(buffer).digest('hex');
}

/** Read the patched target text out of an installation. */
async function readTarget(resourcesDir) {
  const asarPath = join(resourcesDir, 'app.asar');
  const archive = await readArchive(asarPath);
  const entry = getEntry(archive.header, TARGET_ENTRY);
  if (entry === undefined) {
    throw new Error(`this archive has no ${TARGET_ENTRY}; not a DSH desktop shell`);
  }
  const buffer = await readEntry(asarPath, entry, archive.layout.dataOffset);
  return { asarPath, archive, entry, text: buffer.toString('utf8') };
}

/** Read the shell version from the archive's package.json. */
async function readShellVersion(archive, asarPath) {
  const entry = archive.header.files?.['package.json'];
  if (entry === undefined) return undefined;
  const buffer = await readEntry(asarPath, entry, archive.layout.dataOffset);
  try {
    const manifest = JSON.parse(buffer.toString('utf8'));
    return { name: manifest.name, version: manifest.version, commit: manifest.dshBuildCommit };
  } catch {
    return undefined;
  }
}

/** Report one installation's state. */
async function describe(resourcesDir) {
  const { asarPath, archive, text } = await readTarget(resourcesDir);
  const shell = await readShellVersion(archive, asarPath);
  const patched = isPatched(text);
  const backup = backupPath(resourcesDir);
  return {
    resourcesDir,
    asarPath,
    shell,
    patched,
    entries: listEntries(archive.header).length,
    backupExists: existsSync(backup),
    backupPath: backup,
  };
}

/** `status` — never writes. */
async function commandStatus(options) {
  const installations = findInstallations(options.app);
  if (installations.length === 0) {
    requireInstallation(options.app);
  }
  for (const installation of installations) {
    const info = await describe(installation.resourcesDir);
    say(`installation : ${info.resourcesDir}`);
    say(`archive      : ${info.asarPath}`);
    if (info.shell !== undefined) {
      say(`shell        : ${info.shell.name} ${info.shell.version ?? '(unknown version)'}`);
    }
    say(`tray patch   : ${info.patched ? 'applied' : 'not applied'}`);
    say(`backup       : ${info.backupExists ? info.backupPath : 'none'}`);
    say('');
  }
  if (installations.length > 1) {
    say('Multiple installations were found; pass --app to select one.');
  }
}

/** `apply` — back up, patch, verify. */
async function commandApply(options) {
  const installation = requireInstallation(options.app);
  const { resourcesDir } = installation;
  const { asarPath, archive, text } = await readTarget(resourcesDir);

  if (isPatched(text)) {
    say('The tray patch is already applied; nothing to do.');
    return 0;
  }

  const backup = backupPath(resourcesDir);
  if (!existsSync(backup)) {
    await mkdir(backupDir(resourcesDir), { recursive: true });
    await copyFile(asarPath, backup);
    const [sourceHash, backupHash] = await Promise.all([sha256File(asarPath), sha256File(backup)]);
    if (sourceHash !== backupHash) {
      throw new Error('backup verification failed; the installation was not modified');
    }
    say(`backup       : ${backup}`);
  } else {
    say(`backup       : ${backup} (reused)`);
  }

  const result = patchText(text);
  if (result.applied.length === 0) {
    say('Nothing to change.');
    return 0;
  }

  const outcome = await replaceEntry(asarPath, TARGET_ENTRY, (current) => {
    const applied = patchText(current.toString('utf8'));
    return Buffer.from(applied.text, 'utf8');
  });
  say(`patched      : ${outcome.entryPath} (${outcome.oldSize} -> ${outcome.newSize} bytes)`);
  for (const edit of EDITS) say(`  - ${edit.description}`);

  await verifyOrRestore(resourcesDir, backup);
  say('');
  say('Done. Quit DeepSeek Harness completely, then start it again:');
  say('  right-click the tray icon and choose "Restart".');
  return 0;
}

/** Re-read the archive after writing; restore the backup if the result is wrong. */
async function verifyOrRestore(resourcesDir, backup) {
  const { text } = await readTarget(resourcesDir);
  if (isPatched(text)) {
    say('verified     : the archive re-reads with the tray patch present');
    return;
  }
  if (existsSync(backup)) {
    await copyFile(backup, join(resourcesDir, 'app.asar'));
    say('verification failed; the original app.asar was restored from the backup');
  }
  throw new Error('the patched archive did not verify');
}

/** `restore` — put the original archive back. */
async function commandRestore(options) {
  const installation = requireInstallation(options.app);
  const { resourcesDir } = installation;
  const asarPath = join(resourcesDir, 'app.asar');
  const backup = backupPath(resourcesDir);
  if (!existsSync(backup)) {
    say(`No backup at ${backup}; nothing to restore.`);
    return 1;
  }
  const { text } = await readTarget(resourcesDir);
  if (!isPatched(text)) {
    say('The tray patch is not applied; the archive is already original.');
    return 0;
  }
  await copyFile(backup, asarPath);
  const [restored, original] = await Promise.all([sha256File(asarPath), sha256File(backup)]);
  if (restored !== original) throw new Error('restore verification failed');
  say(`restored     : ${asarPath}`);
  say('Quit DeepSeek Harness completely and start it again.');
  return 0;
}

/** `verify` — check the archive reads back consistently. */
async function commandVerify(options) {
  const installation = requireInstallation(options.app);
  const info = await describe(installation.resourcesDir);
  say(`archive      : ${info.asarPath}`);
  say(`entries      : ${info.entries}`);
  say(`tray patch   : ${info.patched ? 'applied' : 'not applied'}`);
  if (info.patched) {
    const { text } = await readTarget(info.resourcesDir);
    const removed = unpatchText(text);
    if (isPatched(removed.text)) throw new Error('the patch cannot be removed cleanly');
    say('reversible   : yes');
  }
  return info.patched ? 0 : 2;
}

/** Parse `--app <path>` out of argv. */
function parseArgs(argv) {
  const options = { app: undefined, command: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--app' || arg === '-a') {
      options.app = argv[index + 1];
      index += 1;
    } else if (arg === '--help' || arg === '-h') {
      options.command = 'help';
    } else if (options.command === undefined) {
      options.command = arg;
    } else {
      throw new Error(`unexpected argument: ${arg}`);
    }
  }
  return options;
}

const HELP = `dsh-tray-restart — add a Restart item to the DeepSeek Harness tray menu

Usage:
  node bin/dsh-tray-restart.js <command> [--app <resources-dir>]

Commands:
  status    Show the installation, shell version, and patch state.
  apply     Back up app.asar and add the tray "Restart" item.
  restore   Put the original app.asar back.
  verify    Re-read the archive and confirm the patch is intact and reversible.

Options:
  -a, --app <dir>   Directory containing app.asar (default: auto-detect).
  -h, --help        Show this help.

The tool patches the packaged Electron shell, because the tray icon belongs to
the main process and cannot be extended by a Web plugin. Close DeepSeek Harness
completely before running "apply", so the running app cannot overwrite the file.
`;

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    say(`${error.message}\n`);
    say(HELP);
    return 1;
  }

  const command = options.command ?? 'status';
  try {
    switch (command) {
      case 'help':
        say(HELP);
        return 0;
      case 'status':
        await commandStatus(options);
        return 0;
      case 'apply':
        return await commandApply(options);
      case 'restore':
        return await commandRestore(options);
      case 'verify':
        return await commandVerify(options);
      default:
        say(`Unknown command: ${command}\n`);
        say(HELP);
        return 1;
    }
  } catch (error) {
    process.stderr.write(`error: ${error.message}\n`);
    return 1;
  }
}

process.exitCode = await main();
