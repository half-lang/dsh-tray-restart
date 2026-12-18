/**
 * Minimal, dependency-free reader/writer for the Electron ASAR archive format.
 *
 * Only the operations this tool needs are implemented: read the header, read one
 * entry, and rewrite one entry while keeping every other entry byte-identical.
 *
 * Archive layout (little endian):
 *
 *   0   uint32  size field value, always 4
 *   4   uint32  headerSize    = 4 + headerStrSize
 *   8   uint32  headerStrSize = 4 + jsonLength + padding
 *   12  uint32  jsonLength
 *   16  ...     JSON header, padded so that headerStrSize is a multiple of 4
 *   dataOffset  payload; every entry `offset` is relative to this position
 */

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';

/** Round a byte count up to the next 4-byte boundary. */
export function align4(value) {
  return (value + 3) & ~3;
}

/**
 * Derive the three header length fields from a JSON payload length.
 * @param {number} jsonLength - UTF-8 byte length of the serialized header.
 * @returns {{ headerStrSize: number, headerSize: number, dataOffset: number }}
 */
export function computeHeaderLayout(jsonLength) {
  const headerStrSize = align4(4 + jsonLength);
  const headerSize = headerStrSize + 4;
  return { headerStrSize, headerSize, dataOffset: 8 + headerSize };
}

/** Serialize the four leading uint32 fields plus the padded JSON payload. */
export function buildHeaderBuffer(jsonBuffer, layout) {
  const prefix = Buffer.alloc(16);
  prefix.writeUInt32LE(4, 0);
  prefix.writeUInt32LE(layout.headerSize, 4);
  prefix.writeUInt32LE(layout.headerStrSize, 8);
  prefix.writeUInt32LE(jsonBuffer.length, 12);
  const padding = Buffer.alloc(layout.dataOffset - 16 - jsonBuffer.length);
  return Buffer.concat([prefix, jsonBuffer, padding]);
}

/**
 * Read an archive header without loading the payload.
 * @param {string} archivePath
 */
export async function readArchive(archivePath) {
  const handle = await fs.open(archivePath, 'r');
  try {
    const prefix = Buffer.alloc(16);
    const { bytesRead } = await handle.read(prefix, 0, 16, 0);
    if (bytesRead !== 16) throw new Error(`not an asar archive: ${archivePath}`);
    const sizeField = prefix.readUInt32LE(0);
    if (sizeField !== 4) throw new Error(`unsupported asar header size field ${sizeField}`);
    const headerSize = prefix.readUInt32LE(4);
    const headerStrSize = prefix.readUInt32LE(8);
    const jsonLength = prefix.readUInt32LE(12);
    const jsonBuffer = Buffer.alloc(jsonLength);
    await handle.read(jsonBuffer, 0, jsonLength, 16);
    const rawJson = jsonBuffer.toString('utf8');
    const header = JSON.parse(rawJson);
    // JSON.parse/stringify round-trips this header exactly; a mismatch would mean
    // the re-serialized header has a different length, so refuse to guess.
    if (JSON.stringify(header) !== rawJson) {
      throw new Error('asar header does not round-trip through JSON; refusing to rewrite it');
    }
    const { size: totalSize } = await handle.stat();
    const layout = { headerStrSize, headerSize, dataOffset: 8 + headerSize };
    const expected = computeHeaderLayout(jsonLength);
    if (expected.dataOffset !== layout.dataOffset) {
      throw new Error(
        `asar header layout is inconsistent (stored ${layout.dataOffset}, derived ${expected.dataOffset})`,
      );
    }
    return { header, jsonLength, jsonBuffer, layout, totalSize };
  } finally {
    await handle.close();
  }
}

/**
 * Walk the header tree into a flat list of file entries.
 * @param {object} header
 * @returns {Array<{ path: string, entry: object }>}
 */
export function listEntries(header) {
  const out = [];
  const walk = (node, prefix) => {
    for (const [name, value] of Object.entries(node)) {
      if (value === null || typeof value !== 'object') continue;
      const path = prefix === '' ? name : `${prefix}/${name}`;
      if (value.files) walk(value.files, path);
      else out.push({ path, entry: value });
    }
  };
  walk(header.files ?? {}, '');
  return out;
}

/**
 * Resolve one entry by its archive path.
 * @param {object} header
 * @param {string} entryPath - Slash-separated path, for example `lib/main.js`.
 */
export function getEntry(header, entryPath) {
  const segments = entryPath.split('/').filter(Boolean);
  if (segments.length === 0) return undefined;
  let node = header.files;
  for (let index = 0; index < segments.length; index += 1) {
    if (node === undefined || node === null) return undefined;
    node = node[segments[index]];
    if (node === undefined || node === null) return undefined;
    const isLast = index === segments.length - 1;
    if (!isLast) {
      // Directories are stored as `{ files: { ... } }`; a file here means the
      // path was wrong, so stop rather than silently reading the wrong entry.
      if (node.files === undefined) return undefined;
      node = node.files;
    }
  }
  if (node.files !== undefined) return undefined;
  return node;
}

/** Read the payload of one entry. */
export async function readEntry(archivePath, entry, dataOffset) {
  if (entry.unpacked) throw new Error('entry is stored outside the archive');
  const handle = await fs.open(archivePath, 'r');
  try {
    const buffer = Buffer.alloc(entry.size);
    await handle.read(buffer, 0, entry.size, dataOffset + Number(entry.offset));
    return buffer;
  } finally {
    await handle.close();
  }
}

/**
 * Recompute the `integrity` record Electron checks when it reads an entry.
 * @param {Buffer} content
 * @param {number} [blockSize] - Block size declared by the archive; defaults to 4 MiB.
 */
export function computeIntegrity(content, blockSize = 4194304) {
  const blocks = [];
  for (let start = 0; start < content.length; start += blockSize) {
    const end = Math.min(start + blockSize, content.length);
    blocks.push(createHash('sha256').update(content.subarray(start, end)).digest('hex'));
  }
  if (blocks.length === 0) blocks.push(createHash('sha256').update(Buffer.alloc(0)).digest('hex'));
  return {
    algorithm: 'SHA256',
    hash: createHash('sha256').update(content).digest('hex'),
    blockSize,
    blocks,
  };
}

/**
 * Replace one entry's payload, preserving every other byte of the archive.
 *
 * Entry offsets are relative to the data start, so changing the header length
 * shifts the whole payload uniformly without invalidating them. Only entries
 * that sit after the replaced one need their `offset` adjusted.
 *
 * @param {string} archivePath
 * @param {string} entryPath
 * @param {(current: Buffer) => Buffer} transform
 * @returns {Promise<{ changed: boolean, oldSize: number, newSize: number, entryPath: string }>}
 */
export async function replaceEntry(archivePath, entryPath, transform) {
  const archive = await readArchive(archivePath);
  const { header, layout } = archive;
  const entry = getEntry(header, entryPath);
  if (entry === undefined) throw new Error(`entry not found in archive: ${entryPath}`);
  if (entry.unpacked) throw new Error(`entry is unpacked, cannot rewrite it: ${entryPath}`);

  const fileBuffer = await fs.readFile(archivePath);
  const payloadStart = layout.dataOffset;
  const entryStart = payloadStart + Number(entry.offset);
  const current = fileBuffer.subarray(entryStart, entryStart + entry.size);
  const next = transform(Buffer.from(current));
  if (next.equals(current)) {
    return { changed: false, oldSize: entry.size, newSize: entry.size, entryPath };
  }

  const delta = next.length - current.length;
  const blockSize = entry.integrity?.blockSize ?? 4194304;
  entry.size = next.length;
  entry.integrity = computeIntegrity(next, blockSize);

  if (delta !== 0) {
    for (const other of listEntries(header)) {
      if (other.entry === entry) continue;
      if (Number(other.entry.offset) > Number(entry.offset)) {
        other.entry.offset = String(Number(other.entry.offset) + delta);
      }
    }
  }

  const jsonBuffer = Buffer.from(JSON.stringify(header), 'utf8');
  const nextLayout = computeHeaderLayout(jsonBuffer.length);
  const dataShift = nextLayout.dataOffset - layout.dataOffset;
  const headerBuffer = buildHeaderBuffer(jsonBuffer, nextLayout);

  const tailStart = entryStart + current.length;
  const pieces = [
    headerBuffer,
    fileBuffer.subarray(payloadStart, entryStart),
    next,
    fileBuffer.subarray(tailStart),
  ];
  const output = Buffer.concat(pieces, fileBuffer.length + delta + dataShift);

  // Write in place: the archive may be open by a running DSH process, which
  // forbids replacing the file by rename on Windows but permits writing it.
  const handle = await fs.open(archivePath, 'r+');
  try {
    let written = 0;
    while (written < output.length) {
      const { bytesWritten } = await handle.write(
        output,
        written,
        output.length - written,
        written,
      );
      if (bytesWritten <= 0) throw new Error('short write while patching the archive');
      written += bytesWritten;
    }
    await handle.truncate(output.length);
  } finally {
    await handle.close();
  }

  return { changed: true, oldSize: current.length, newSize: next.length, entryPath };
}

/**
 * Replace one entry by appending its new payload at the end of the archive.
 *
 * `replaceEntry` shifts the offset of every entry after the rewritten one. That
 * is fine while DSH is stopped, but a running DSH process caches the archive
 * header at startup and keeps reading through it. Moving another entry's payload
 * would make that process read the wrong bytes, so this writer keeps the absolute
 * file position of every entry it does not touch exactly where it was.
 *
 * The rewritten entry keeps its old bytes in place as an unreferenced hole and
 * gains a fresh copy at the end; only its `offset` and `size` change. Because
 * `offset` is relative to `dataOffset`, a header whose padded size changes would
 * still move every entry, so this refuses that case instead of guessing.
 *
 * @param {string} archivePath
 * @param {string} entryPath
 * @param {(current: Buffer) => Buffer} transform
 * @returns {Promise<{ changed: boolean, oldSize: number, newSize: number, entryPath: string, strategy: 'append' }>}
 */
export async function appendEntry(archivePath, entryPath, transform) {
  const archive = await readArchive(archivePath);
  const { header, layout, totalSize } = archive;
  const entry = getEntry(header, entryPath);
  if (entry === undefined) throw new Error(`entry not found in archive: ${entryPath}`);
  if (entry.unpacked) throw new Error(`entry is unpacked, cannot rewrite it: ${entryPath}`);

  const fileBuffer = await fs.readFile(archivePath);
  const entryStart = layout.dataOffset + Number(entry.offset);
  const current = fileBuffer.subarray(entryStart, entryStart + entry.size);
  const next = transform(Buffer.from(current));
  if (next.equals(current)) {
    return { changed: false, oldSize: entry.size, newSize: entry.size, entryPath, strategy: 'append' };
  }

  const previous = {
    offset: entry.offset,
    size: entry.size,
    integrity: entry.integrity,
  };
  const blockSize = entry.integrity?.blockSize ?? 4194304;

  // Append after the last byte of the file; `offset` is payload-relative.
  entry.offset = String(totalSize - layout.dataOffset);
  entry.size = next.length;
  entry.integrity = computeIntegrity(next, blockSize);

  const jsonBuffer = Buffer.from(JSON.stringify(header), 'utf8');
  const nextLayout = computeHeaderLayout(jsonBuffer.length);
  if (nextLayout.dataOffset !== layout.dataOffset) {
    // Every offset is relative to dataOffset, so a different padded header would
    // move entries this writer promised not to move. Restore and let the caller
    // fall back to the shifting writer, which requires the app to be stopped.
    entry.offset = previous.offset;
    entry.size = previous.size;
    entry.integrity = previous.integrity;
    throw new Error(
      `appending would move the header (${layout.dataOffset} -> ${nextLayout.dataOffset}); ` +
        'close DeepSeek Harness and apply again',
    );
  }

  // Write the header in place, then append the new payload at the old end.
  const headerBuffer = buildHeaderBuffer(jsonBuffer, nextLayout);
  const handle = await fs.open(archivePath, 'r+');
  try {
    let headerWritten = 0;
    while (headerWritten < headerBuffer.length) {
      const { bytesWritten } = await handle.write(
        headerBuffer,
        headerWritten,
        headerBuffer.length - headerWritten,
        headerWritten,
      );
      if (bytesWritten <= 0) throw new Error('short write while rewriting the archive header');
      headerWritten += bytesWritten;
    }
    let written = 0;
    while (written < next.length) {
      const { bytesWritten } = await handle.write(
        next,
        written,
        next.length - written,
        totalSize + written,
      );
      if (bytesWritten <= 0) throw new Error('short write while appending the archive entry');
      written += bytesWritten;
    }
  } finally {
    await handle.close();
  }

  return {
    changed: true,
    oldSize: current.length,
    newSize: next.length,
    entryPath,
    strategy: 'append',
  };
}
