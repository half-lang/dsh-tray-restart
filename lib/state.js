/**
 * Patch state, backup handling, and the apply/restore operations.
 *
 * Shared by the Host plugin and the CLI so both report and write the same thing.
 * Three ideas hold this together:
 *
 *   - a backup belongs to one shell build, identified by the archive hash, so a
 *     backup taken before a DSH update is never restored over the new archive;
 *   - the writer appends instead of shifting, so applying while DSH runs cannot
 *     make that process read the wrong bytes;
 *   - every write is verified by re-reading the archive, and a failed
 *     verification puts the previous bytes back.
 */

import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';

import { appendEntry, getEntry, listEntries, readArchive, readEntry, replaceEntry } from './asar.js';
import { EDITS, isPatched, patchText } from './patch.js';

/** Archive entry the patch rewrites. */
export const TARGET_ENTRY = 'lib/main.js';

/** Directory, beside `app.asar`, that holds the backup and its metadata. */
export const BACKUP_DIR_NAME = 'dsh-tray-restart-backups';

/** Metadata file describing which archive a backup came from. */
const BACKUP_META = 'backup.json';

/** Path of one installation's backup archive. */
export function backupPath(resourcesDir) {
  return join(resourcesDir, BACKUP_DIR_NAME, 'app.asar.orig');
}

/** Path of the backup metadata for one installation. */
export function backupMetaPath(resourcesDir) {
  return join(resourcesDir, BACKUP_DIR_NAME, BACKUP_META);
}

/** Hash a file so a backup can be proven byte-identical. */
export async function sha256File(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

/** Read `lib/main.js` and the archive metadata around it. */
export async function readTarget(resourcesDir) {
  const asarPath = join(resourcesDir, 'app.asar');
  const archive = await readArchive(asarPath);
  const entry = getEntry(archive.header, TARGET_ENTRY);
  if (entry === undefined) {
    throw new Error(`this archive has no ${TARGET_ENTRY}; not a DSH desktop shell`);
  }
  const buffer = await readEntry(asarPath, entry, archive.layout.dataOffset);
  return { asarPath, archive, entry, text: buffer.toString('utf8') };
}

/** Read the shell version out of the archive's own package.json. */
export async function readShellVersion(archive, asarPath) {
  const entry = getEntry(archive.header, 'package.json');
  if (entry === undefined) return undefined;
  const buffer = await readEntry(asarPath, entry, archive.layout.dataOffset);
  try {
    const manifest = JSON.parse(buffer.toString('utf8'));
    return { name: manifest.name, version: manifest.version };
  } catch {
    return undefined;
  }
}

/** Read the stored backup metadata, if any. */
export async function readBackupMeta(resourcesDir) {
  const path = backupMetaPath(resourcesDir);
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * Whether the stored backup may be reused for the archive currently on disk.
 *
 * A DSH update replaces `app.asar` wholesale, which leaves the old backup
 * describing a build that no longer exists. Restoring it would downgrade the
 * application, so the caller must discard it and take a fresh one instead.
 *
 * @param {string} resourcesDir
 * @param {{ expect: 'original' | 'patched' }} options - Which form the live
 *   archive is in: `original` while applying, `patched` while restoring.
 */
export async function backupStatus(resourcesDir, options) {
  const backup = backupPath(resourcesDir);
  if (!existsSync(backup)) return { usable: false, reason: 'no backup' };

  const asarPath = join(resourcesDir, 'app.asar');
  const archiveHash = await sha256File(asarPath);
  const meta = await readBackupMeta(resourcesDir);

  if (meta === undefined) {
    // A backup written by an earlier release has no metadata. Size equality is
    // enough to notice a wholesale replacement without trusting a format we do
    // not know, so accept it only in that weaker sense.
    const [live, stored] = await Promise.all([stat(asarPath), stat(backup)]);
    return live.size === stored.size
      ? { usable: true, reason: 'archive size matches the legacy backup', legacy: true }
      : { usable: false, reason: 'the archive size differs from the legacy backup (DSH was updated)' };
  }

  const expected = options.expect === 'patched' ? meta.patchedHash : meta.originalHash;
  if (typeof expected !== 'string') {
    return { usable: false, reason: 'the backup metadata is incomplete' };
  }
  return archiveHash === expected
    ? { usable: true, reason: 'the archive matches the backup metadata' }
    : {
        usable: false,
        reason:
          options.expect === 'patched'
            ? 'the archive changed after the backup was taken (DSH was updated)'
            : 'the archive differs from the one the backup was taken from (DSH was updated)',
      };
}

/** Describe one installation without writing anything. */
export async function describeInstallation(resourcesDir) {
  const { asarPath, archive, text } = await readTarget(resourcesDir);
  const patched = isPatched(text);
  const backupExists = existsSync(backupPath(resourcesDir));
  const status = backupExists
    ? await backupStatus(resourcesDir, { expect: patched ? 'patched' : 'original' })
    : { usable: false, reason: 'no backup' };
  return {
    resourcesDir,
    asarPath,
    shell: await readShellVersion(archive, asarPath),
    patched,
    entries: listEntries(archive.header).length,
    backupExists,
    backupPath: backupPath(resourcesDir),
    backupUsable: status.usable,
    backupReason: status.reason,
    archiveSize: (await stat(asarPath)).size,
  };
}

/**
 * Write the patch, verify it, and roll back if the result does not read back.
 *
 * @param {string} resourcesDir
 * @param {{ strategy?: 'append' | 'shift' }} [options] - `append` keeps every
 *   other entry at its current file position, so it is safe while DSH runs.
 */
export async function applyPatch(resourcesDir, options = {}) {
  const strategy = options.strategy ?? 'append';
  const { asarPath, text } = await readTarget(resourcesDir);

  if (isPatched(text)) {
    return { changed: false, alreadyApplied: true, resourcesDir, asarPath, strategy };
  }

  const backup = backupPath(resourcesDir);
  const metaPath = backupMetaPath(resourcesDir);
  const originalHash = await sha256File(asarPath);

  // A backup left by an earlier DSH build cannot describe this archive, so drop
  // it rather than reuse it; keeping it would let a later restore downgrade.
  const existing = await backupStatus(resourcesDir, { expect: 'original' });
  let backupNote;
  if (!existing.usable) {
    await discardBackup(resourcesDir);
    await mkdir(dirname(backup), { recursive: true });
    await copyFile(asarPath, backup);
    if ((await sha256File(backup)) !== originalHash) {
      throw new Error('backup verification failed; the installation was not modified');
    }
    backupNote = backup;
  } else {
    backupNote = `${backup} (reused)`;
  }

  const write = strategy === 'append' ? appendEntry : replaceEntry;
  const outcome = await write(asarPath, TARGET_ENTRY, (current) =>
    Buffer.from(patchText(current.toString('utf8')).text, 'utf8'),
  );

  // Record which archive the backup describes, now that the patched hash is known.
  const patchedHash = await sha256File(asarPath);
  const shell = await readShellVersion(await readArchive(asarPath), asarPath);
  await writeFile(
    metaPath,
    `${JSON.stringify(
      {
        formatVersion: 1,
        shell: shell ?? null,
        originalHash,
        patchedHash,
        createdAt: new Date().toISOString(),
        strategy,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  // Re-read before reporting success; put the original bytes back on failure.
  const after = await readTarget(resourcesDir);
  if (!isPatched(after.text)) {
    await copyFile(backup, asarPath);
    throw new Error('the patched archive did not verify; the original was restored');
  }

  return {
    changed: true,
    alreadyApplied: false,
    resourcesDir,
    asarPath,
    backup,
    backupNote,
    oldSize: outcome.oldSize,
    newSize: outcome.newSize,
    strategy,
    shell,
  };
}

/** Put the original archive back, but only while the backup still describes it. */
export async function restorePatch(resourcesDir) {
  const backup = backupPath(resourcesDir);
  if (!existsSync(backup)) {
    return { changed: false, reason: `no backup at ${backup}` };
  }
  const { text } = await readTarget(resourcesDir);
  if (!isPatched(text)) {
    return { changed: false, reason: 'the patch is not applied; the archive is already original' };
  }
  const status = await backupStatus(resourcesDir, { expect: 'patched' });
  if (!status.usable) {
    return { changed: false, reason: `refusing to restore: ${status.reason}` };
  }
  const asarPath = join(resourcesDir, 'app.asar');
  await copyFile(backup, asarPath);
  const [restored, original] = await Promise.all([sha256File(asarPath), sha256File(backup)]);
  if (restored !== original) throw new Error('restore verification failed');
  return { changed: true, asarPath };
}

/** Remove a stale backup and its metadata so a fresh one can be taken. */
export async function discardBackup(resourcesDir) {
  for (const path of [backupPath(resourcesDir), backupMetaPath(resourcesDir)]) {
    if (existsSync(path)) await unlink(path);
  }
}

/** The edits this bundle performs, for user-facing descriptions. */
export { EDITS };
