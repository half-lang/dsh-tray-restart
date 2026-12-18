#!/usr/bin/env node
/**
 * dsh-tray-restart — command-line front end for the bundle's tray patch.
 *
 * The same work is available inside DeepSeek Harness as `/tray-restart`; this
 * entry point exists for the cases where the app cannot be started, or where a
 * shell is more convenient than the composer.
 *
 * Commands:
 *   status   Report the installation and whether the tray patch is applied.
 *   apply    Back up app.asar and add the tray "Restart" item.
 *   restore  Put the original app.asar back.
 *   verify   Re-read the archive and confirm the patch is intact and reversible.
 */

import { existsSync } from 'node:fs';
import { readArchive } from '../lib/asar.js';
import { EDITS, isPatched, unpatchText } from '../lib/patch.js';
import { findInstallations, requireInstallation } from '../lib/locate.js';
import {
  applyPatch,
  describeInstallation,
  restorePatch,
} from '../lib/state.js';

/** Print a line of human-readable output. */
function say(message) {
  process.stdout.write(`${message}\n`);
}

/** `status` — never writes. */
async function commandStatus(options) {
  const installations = findInstallations(options.app);
  if (installations.length === 0) requireInstallation(options.app);
  for (const installation of installations) {
    const info = await describeInstallation(installation.resourcesDir);
    say(`installation : ${info.resourcesDir}`);
    say(`archive      : ${info.asarPath}`);
    if (info.shell !== undefined) {
      say(`shell        : ${info.shell.name} ${info.shell.version ?? '(unknown version)'}`);
    }
    say(`tray patch   : ${info.patched ? 'applied' : 'not applied'}`);
    const backup = info.backupExists
      ? `${info.backupPath}${info.backupUsable ? '' : ` (unusable: ${info.backupReason})`}`
      : 'none';
    say(`backup       : ${backup}`);
    say('');
  }
  if (installations.length > 1) say('Multiple installations found; pass --app to select one.');
}

/** `apply` — back up, patch, verify. */
async function commandApply(options) {
  const installation = requireInstallation(options.app);
  const result = await applyPatch(installation.resourcesDir, { strategy: 'append' });
  if (result.alreadyApplied) {
    say('The tray patch is already applied; nothing to do.');
    return 0;
  }
  say(`backup       : ${result.backupNote}`);
  say(`patched      : lib/main.js (${result.oldSize} -> ${result.newSize} bytes)`);
  for (const edit of EDITS) say(`  - ${edit.description}`);
  say('verified     : the archive re-reads with the tray patch present');
  say('');
  say('Done. Quit DeepSeek Harness completely, then start it again:');
  say('  right-click the tray icon and choose "Restart".');
  return 0;
}

/** `restore` — put the original archive back. */
async function commandRestore(options) {
  const installation = requireInstallation(options.app);
  const result = await restorePatch(installation.resourcesDir);
  if (!result.changed) {
    say(`${result.reason}.`);
    return result.reason.startsWith('refusing') ? 1 : 0;
  }
  say(`restored     : ${result.asarPath}`);
  say('Quit DeepSeek Harness completely and start it again.');
  return 0;
}

/** `verify` — check the archive reads back consistently. */
async function commandVerify(options) {
  const installation = requireInstallation(options.app);
  const info = await describeInstallation(installation.resourcesDir);
  say(`archive      : ${info.asarPath}`);
  say(`entries      : ${info.entries}`);
  say(`tray patch   : ${info.patched ? 'applied' : 'not applied'}`);
  if (info.patched) {
    const archive = await readArchive(info.asarPath);
    say(`dataOffset   : ${archive.layout.dataOffset}`);
    const { getEntry, readEntry } = await import('../lib/asar.js');
    const entry = getEntry(archive.header, 'lib/main.js');
    const text = (await readEntry(info.asarPath, entry, archive.layout.dataOffset)).toString('utf8');
    if (isPatched(unpatchText(text).text)) throw new Error('the patch cannot be removed cleanly');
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
  dsh-tray-restart <command> [--app <resources-dir>]

Commands:
  status    Show the installation, shell version, and patch state.
  apply     Back up app.asar and add the tray "Restart" item.
  restore   Put the original app.asar back.
  verify    Re-read the archive and confirm the patch is intact and reversible.

Options:
  -a, --app <dir>   Directory containing app.asar (default: auto-detect).
  -h, --help        Show this help.

The same commands are available inside DeepSeek Harness as /tray-restart.
"apply" appends the patched file instead of shifting other entries, so it is
safe while DeepSeek Harness is running; the menu row still needs one restart.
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
