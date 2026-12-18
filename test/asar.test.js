/**
 * Tests for the archive writer and the patch definition.
 *
 * The archive tests build a synthetic archive so they run anywhere. One test
 * then exercises a real DSH installation when `DSH_APP_DIR` points at one; it
 * is skipped otherwise so the suite stays portable.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  align4,
  appendEntry,
  buildHeaderBuffer,
  computeHeaderLayout,
  computeIntegrity,
  getEntry,
  listEntries,
  readArchive,
  readEntry,
  replaceEntry,
} from '../lib/asar.js';
import { APPLIED_MARKERS, EDITS, isPatched, patchText, unpatchText } from '../lib/patch.js';

/** Build a minimal but format-accurate archive from a path -> Buffer map. */
async function writeFixtureArchive(archivePath, files) {
  const root = { files: {} };
  const payloads = [];
  let offset = 0;
  for (const [path, content] of Object.entries(files)) {
    const segments = path.split('/');
    let node = root;
    for (const segment of segments.slice(0, -1)) {
      node.files[segment] ??= { files: {} };
      node = node.files[segment];
    }
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    node.files[segments.at(-1)] = {
      size: buffer.length,
      offset: String(offset),
      integrity: computeIntegrity(buffer),
    };
    payloads.push(buffer);
    offset += buffer.length;
  }
  const jsonBuffer = Buffer.from(JSON.stringify(root), 'utf8');
  const layout = computeHeaderLayout(jsonBuffer.length);
  const header = buildHeaderBuffer(jsonBuffer, layout);
  await writeFile(archivePath, Buffer.concat([header, ...payloads]));
  return { layout, root };
}

/** A temporary directory that the caller must remove. */
async function tempDir(prefix) {
  return mkdtemp(join(tmpdir(), prefix));
}

test('align4 rounds up to the next four-byte boundary', () => {
  assert.equal(align4(0), 0);
  assert.equal(align4(1), 4);
  assert.equal(align4(4), 4);
  assert.equal(align4(5), 8);
});

test('computeHeaderLayout matches the format Electron writes', () => {
  const layout = computeHeaderLayout(10);
  assert.equal(layout.headerStrSize, 16);
  assert.equal(layout.headerSize, 20);
  assert.equal(layout.dataOffset, 28);
});

test('a fixture archive round-trips its header and payloads', async () => {
  const dir = await tempDir('dsh-tray-restart-');
  try {
    const archivePath = join(dir, 'app.asar');
    const { layout } = await writeFixtureArchive(archivePath, {
      'package.json': '{"name":"@deepseek-ai/dsh-desktop"}',
      'lib/main.js': 'const a = 1;\nconst b = 2;\n',
      'lib/other.js': 'console.log("other");\n',
    });

    const archive = await readArchive(archivePath);
    assert.equal(archive.layout.dataOffset, layout.dataOffset);
    assert.equal(listEntries(archive.header).length, 3);

    const mainEntry = getEntry(archive.header, 'lib/main.js');
    assert.ok(mainEntry);
    const text = (await readEntry(archivePath, mainEntry, archive.layout.dataOffset)).toString('utf8');
    assert.equal(text, 'const a = 1;\nconst b = 2;\n');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('replaceEntry shifts later offsets and refreshes integrity', async () => {
  const dir = await tempDir('dsh-tray-restart-');
  try {
    const archivePath = join(dir, 'app.asar');
    const before = {
      'package.json': '{"name":"@deepseek-ai/dsh-desktop"}',
      'lib/main.js': 'const a = 1;\nconst b = 2;\n',
      'lib/other.js': 'console.log("other");\n',
    };
    await writeFixtureArchive(archivePath, before);
    const originalSize = (await stat(archivePath)).size;

    const replacement = 'const a = 1;\nconst b = 2;\nconst c = 3;\n';
    const outcome = await replaceEntry(archivePath, 'lib/main.js', () => Buffer.from(replacement, 'utf8'));
    assert.equal(outcome.changed, true);

    const after = await readArchive(archivePath);
    const mainEntry = getEntry(after.header, 'lib/main.js');
    const mainText = (await readEntry(archivePath, mainEntry, after.layout.dataOffset)).toString('utf8');
    assert.equal(mainText, replacement);

    // The trailing entry must still read back correctly after the shift.
    const otherEntry = getEntry(after.header, 'lib/other.js');
    const otherText = (await readEntry(archivePath, otherEntry, after.layout.dataOffset)).toString('utf8');
    assert.equal(otherText, before['lib/other.js']);

    // Integrity is recomputed, not copied.
    const expected = createHash('sha256').update(Buffer.from(replacement, 'utf8')).digest('hex');
    assert.equal(mainEntry.integrity.hash, expected);
    assert.notEqual((await stat(archivePath)).size, originalSize);

    // Every other entry keeps its own integrity record.
    const packageEntry = getEntry(after.header, 'package.json');
    const expectedPackage = createHash('sha256')
      .update(Buffer.from(before['package.json'], 'utf8'))
      .digest('hex');
    assert.equal(packageEntry.integrity.hash, expectedPackage);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('replaceEntry is a no-op when the transform returns the same bytes', async () => {
  const dir = await tempDir('dsh-tray-restart-');
  try {
    const archivePath = join(dir, 'app.asar');
    await writeFixtureArchive(archivePath, { 'lib/main.js': 'unchanged\n' });
    const hashBefore = createHash('sha256').update(await readFile(archivePath)).digest('hex');
    const outcome = await replaceEntry(archivePath, 'lib/main.js', (current) => Buffer.from(current));
    assert.equal(outcome.changed, false);
    const hashAfter = createHash('sha256').update(await readFile(archivePath)).digest('hex');
    assert.equal(hashAfter, hashBefore);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('appendEntry leaves every other entry at its current file position', async () => {
  const dir = await tempDir('dsh-tray-restart-');
  try {
    const archivePath = join(dir, 'app.asar');
    await writeFixtureArchive(archivePath, {
      'lib/main.js': 'const a = 1;\n',
      'lib/other.js': 'console.log("other");\n',
      'renderer/page.html': '<html></html>\n',
    });

    const before = await readArchive(archivePath);
    const beforeMap = new Map(
      listEntries(before.header)
        .filter((item) => !item.entry.unpacked)
        .map((item) => [item.path, { ...item.entry }]),
    );
    const beforeSize = (await stat(archivePath)).size;

    const replacement = 'const a = 1;\nconst b = 2;\n';
    const outcome = await appendEntry(archivePath, 'lib/main.js', () =>
      Buffer.from(replacement, 'utf8'),
    );
    assert.equal(outcome.changed, true);
    assert.equal(outcome.strategy, 'append');

    const after = await readArchive(archivePath);
    const afterMap = new Map(
      listEntries(after.header)
        .filter((item) => !item.entry.unpacked)
        .map((item) => [item.path, item.entry]),
    );

    // The header padding must not change, or every offset would move with it.
    assert.equal(after.layout.dataOffset, before.layout.dataOffset);

    // Exactly one entry moves: the one that was rewritten.
    const moved = [...beforeMap.keys()].filter(
      (path) => Number(beforeMap.get(path).offset) !== Number(afterMap.get(path).offset),
    );
    assert.deepEqual(moved, ['lib/main.js']);

    // A running process reads other entries by their cached offsets, so their
    // bytes at the old absolute position must still be what the header says.
    for (const path of ['lib/other.js', 'renderer/page.html']) {
      const buffer = await readEntry(archivePath, afterMap.get(path), after.layout.dataOffset);
      assert.equal(buffer.toString('utf8'), (await readEntry(
        archivePath,
        beforeMap.get(path),
        before.layout.dataOffset,
      )).toString('utf8'));
    }

    // The rewritten entry reads back at its new appended position.
    const mainText = (
      await readEntry(archivePath, afterMap.get('lib/main.js'), after.layout.dataOffset)
    ).toString('utf8');
    assert.equal(mainText, replacement);

    // The old bytes stay behind as an unreferenced hole, so the file grows.
    assert.ok((await stat(archivePath)).size > beforeSize);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('appendEntry is a no-op when the transform returns the same bytes', async () => {
  const dir = await tempDir('dsh-tray-restart-');
  try {
    const archivePath = join(dir, 'app.asar');
    await writeFixtureArchive(archivePath, { 'lib/main.js': 'unchanged\n' });
    const before = createHash('sha256').update(await readFile(archivePath)).digest('hex');
    const outcome = await appendEntry(archivePath, 'lib/main.js', (current) => Buffer.from(current));
    assert.equal(outcome.changed, false);
    const after = createHash('sha256').update(await readFile(archivePath)).digest('hex');
    assert.equal(after, before);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('patchText is unique, marker-guarded, and reversible', () => {
  const source = [
    '\t\t\t{ type: "separator" },',
    '\t\t\t{',
    '\t\t\t\tlabel: messages.quitApplication,',
    '\t\t\t\tclick: () => {',
    '\t\t\t\t\tthis.options.quit();',
    '\t\t\t\t}',
    '\t\t\t}',
    '\t\t]));',
    '\t}',
    '\t/** Remove the icon. */',
    '\t\t\tquit: () => {',
    '\t\t\t\tapp.quit();',
    '\t\t\t}',
    '\t\t});',
  ].join('\n');

  assert.equal(isPatched(source), false);
  const patched = patchText(source);
  assert.equal(patched.applied.length, EDITS.length);
  assert.equal(isPatched(patched.text), true);
  for (const marker of APPLIED_MARKERS) assert.ok(patched.text.includes(marker));

  // Applying twice is a no-op.
  const again = patchText(patched.text);
  assert.deepEqual(again.applied, []);

  const restored = unpatchText(patched.text);
  assert.equal(restored.text, source);
  assert.equal(isPatched(restored.text), false);
});

test('patchText refuses an ambiguous anchor', () => {
  const doubled = `${EDITS[0].find}\n${EDITS[0].find}`;
  assert.throws(() => patchText(doubled), /ambiguous/);
});

test('patchText refuses a file without the anchors', () => {
  assert.throws(() => patchText('console.log("unrelated");\n'), /anchor for/);
});

test('a real DSH installation can be patched, verified, and restored', async (t) => {
  const resourcesDir = process.env.DSH_APP_DIR;
  if (resourcesDir === undefined || !existsSync(join(resourcesDir, 'app.asar'))) {
    t.skip('set DSH_APP_DIR to a DSH resources directory to run this test');
    return;
  }
  const dir = await tempDir('dsh-tray-restart-real-');
  const copy = join(dir, 'app.asar');
  try {
    await copyFile(join(resourcesDir, 'app.asar'), copy);
    const archive = await readArchive(copy);
    const entry = getEntry(archive.header, 'lib/main.js');
    assert.ok(entry, 'the real archive must contain lib/main.js');
    const onDisk = (
      await readEntry(copy, entry, archive.layout.dataOffset)
    ).toString('utf8');

    // The installation may already be patched; start from a clean baseline so
    // this test measures the patch, not whatever state the machine is in.
    const original = isPatched(onDisk) ? unpatchText(onDisk).text : onDisk;
    assert.equal(isPatched(original), false);
    const originalSize = Buffer.byteLength(original, 'utf8');

    const patchedText = patchText(original);
    assert.equal(patchedText.applied.length, EDITS.length);
    await replaceEntry(copy, 'lib/main.js', () => Buffer.from(patchedText.text, 'utf8'));

    const after = await readArchive(copy);
    const afterEntry = getEntry(after.header, 'lib/main.js');
    const afterText = (
      await readEntry(copy, afterEntry, after.layout.dataOffset)
    ).toString('utf8');
    assert.equal(isPatched(afterText), true);
    assert.ok(afterEntry.size > originalSize);

    // Reversing the text patch must reproduce the original byte for byte.
    assert.equal(unpatchText(afterText).text, original);

    // Other entries still read correctly after the offset shift.
    const packageEntry = getEntry(after.header, 'package.json');
    const packageText = (
      await readEntry(copy, packageEntry, after.layout.dataOffset)
    ).toString('utf8');
    assert.match(packageText, /@deepseek-ai\/dsh-desktop/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
