/**
 * Host half of the dsh-tray-restart bundle.
 *
 * Registers the `/tray-restart` slash command. The command inspects and patches
 * the packaged DeepSeek Harness desktop shell so its system-tray context menu
 * gains a "Restart" item.
 *
 * Why a shell patch and not a UI plugin: the tray icon is created by the
 * Electron main process. Host and Client plugins both run outside it, and the
 * shell exposes no IPC channel for adding tray rows or relaunching the app, so
 * the only way to add the item is to edit the packaged `app.asar`.
 *
 * @module dsh-tray-restart
 */

import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { getEntry, readArchive, readEntry, replaceEntry } from './lib/asar.js';
import { isPatched, patchText, unpatchText } from './lib/patch.js';
import { findInstallations } from './lib/locate.js';

export const name = 'tray-restart';
export const inject = ['commands'];

const TARGET_ENTRY = 'lib/main.js';
const BACKUP_DIR_NAME = 'dsh-tray-restart-backups';

const USAGE = [
  'Usage: /tray-restart [status|apply|restore]',
  '  status   Show whether the tray patch is applied (default).',
  '  apply    Back up app.asar and add the tray "Restart" item.',
  '  restore  Put the original app.asar back.',
].join('\n');

/** Where this bundle lives, used as one installation search root. */
const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** Path of this installation's backup. */
function backupPath(resourcesDir) {
  return join(resourcesDir, BACKUP_DIR_NAME, 'app.asar.orig');
}

/** Hash a file so a backup can be proven byte-identical. */
async function sha256File(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

/** Read `lib/main.js` and its archive metadata. */
async function readTarget(resourcesDir) {
  const asarPath = join(resourcesDir, 'app.asar');
  const archive = await readArchive(asarPath);
  const entry = getEntry(archive.header, TARGET_ENTRY);
  if (entry === undefined) throw new Error(`this archive has no ${TARGET_ENTRY}`);
  const buffer = await readEntry(asarPath, entry, archive.layout.dataOffset);
  return { asarPath, archive, entry, text: buffer.toString('utf8') };
}

/** Resolve the one installation to operate on. */
function resolveInstallation() {
  const found = findInstallations(undefined, [PACKAGE_ROOT]);
  if (found.length === 0) {
    throw new Error(
      'No DeepSeek Harness desktop installation found (no resources/app.asar). ' +
        'This command only works in the packaged Desktop app.',
    );
  }
  if (found.length > 1) {
    const list = found.map((item) => `  ${item.resourcesDir}`).join('\n');
    throw new Error(`More than one installation found:\n${list}`);
  }
  return found[0];
}

/** Report the current state without writing anything. */
async function reportStatus() {
  const installation = resolveInstallation();
  const { asarPath, text } = await readTarget(installation.resourcesDir);
  const backup = backupPath(installation.resourcesDir);
  const size = (await stat(asarPath)).size;
  return [
    `Installation: ${installation.resourcesDir}`,
    `Archive: ${asarPath} (${size.toLocaleString()} bytes)`,
    `Tray patch: ${isPatched(text) ? 'applied' : 'not applied'}`,
    `Backup: ${existsSync(backup) ? backup : 'none'}`,
    '',
    isPatched(text)
      ? 'Right-click the tray icon to use Restart. A DSH update replaces app.asar, so re-run /tray-restart apply afterwards.'
      : 'Run /tray-restart apply, then quit and restart DeepSeek Harness once.',
  ].join('\n');
}

/** Back up and patch, then verify by re-reading the archive. */
async function applyPatch() {
  const installation = resolveInstallation();
  const { resourcesDir } = installation;
  const { asarPath, text } = await readTarget(resourcesDir);

  if (isPatched(text)) {
    return 'The tray patch is already applied; nothing to do.';
  }

  const backup = backupPath(resourcesDir);
  let backupNote = `${backup} (reused)`;
  if (!existsSync(backup)) {
    await mkdir(dirname(backup), { recursive: true });
    await copyFile(asarPath, backup);
    const [sourceHash, backupHash] = await Promise.all([sha256File(asarPath), sha256File(backup)]);
    if (sourceHash !== backupHash) {
      throw new Error('backup verification failed; the installation was not modified');
    }
    backupNote = backup;
  }

  const outcome = await replaceEntry(asarPath, TARGET_ENTRY, (current) =>
    Buffer.from(patchText(current.toString('utf8')).text, 'utf8'),
  );

  // Re-read before reporting success; roll back if the result does not verify.
  const after = await readTarget(resourcesDir);
  if (!isPatched(after.text)) {
    await copyFile(backup, asarPath);
    throw new Error('the patched archive did not verify; the original was restored');
  }

  return [
    `Backup: ${backupNote}`,
    `Patched: ${outcome.entryPath} (${outcome.oldSize} -> ${outcome.newSize} bytes)`,
    'Verified: the archive re-reads with the tray patch present',
    '',
    'Quit DeepSeek Harness completely, then start it again.',
    'Right-click the tray icon and choose Restart.',
  ].join('\n');
}

/** Put the original archive back. */
async function restorePatch() {
  const installation = resolveInstallation();
  const { resourcesDir } = installation;
  const asarPath = join(resourcesDir, 'app.asar');
  const backup = backupPath(resourcesDir);

  if (!existsSync(backup)) return `No backup at ${backup}; nothing to restore.`;
  const { text } = await readTarget(resourcesDir);
  if (!isPatched(text)) return 'The tray patch is not applied; the archive is already original.';

  await copyFile(backup, asarPath);
  const [restored, original] = await Promise.all([sha256File(asarPath), sha256File(backup)]);
  if (restored !== original) throw new Error('restore verification failed');

  return [`Restored: ${asarPath}`, 'Quit DeepSeek Harness completely and start it again.'].join('\n');
}

/**
 * Execute one `/tray-restart` invocation.
 * @param {string} rawInput - Everything the user typed after the command name.
 */
async function runCommand(rawInput) {
  const action = rawInput.trim().toLowerCase();
  if (action === '' || action === 'status') return reportStatus();
  if (action === 'apply') return applyPatch();
  if (action === 'restore') return restorePatch();
  return USAGE;
}

/**
 * Register the slash command.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  ctx.effect(
    () =>
      ctx.commands.register({
        name: 'tray-restart',
        description: 'Add a Restart item to the DeepSeek Harness tray menu',
        input: { hint: '[status|apply|restore]' },
        async handler(invocation) {
          try {
            const text = await runCommand(invocation.rawInput);
            return { kind: 'success', text };
          } catch (error) {
            return {
              kind: 'error',
              text: `tray-restart: ${error instanceof Error ? error.message : String(error)}`,
            };
          }
        },
      }),
    'tray-restart command',
  );
}

/** Exported for the CLI and tests; not part of the plugin surface. */
export const internals = { runCommand, reportStatus, applyPatch, restorePatch, unpatchText };
