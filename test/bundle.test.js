/**
 * Bundle contract tests.
 *
 * These check the parts a marketplace or the plugin manager reads before any
 * code runs: the manifest declares `dsh.bundle`, the patch file inserts the row
 * the package expects, and every referenced resource exists and is well formed.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const manifest = JSON.parse(read('package.json'));

test('the manifest declares dsh.bundle with a patch file that exists', () => {
  assert.equal(typeof manifest.dsh, 'object');
  assert.equal(typeof manifest.dsh.bundle, 'object');
  const patchPath = manifest.dsh.bundle.patch;
  assert.equal(typeof patchPath, 'string');
  assert.ok(existsSync(join(ROOT, patchPath)), `${patchPath} must exist`);
});

test('the patch inserts the row named after the package', () => {
  const patch = read(manifest.dsh.bundle.patch);
  assert.match(patch, /^-\s*insert:/m);
  assert.match(patch, new RegExp(`id:\\s*${manifest.name}`));
  assert.match(patch, new RegExp(`name:\\s*${manifest.name}`));
});

test('the package exports every path it points at', () => {
  for (const target of Object.values(manifest.exports)) {
    if (typeof target !== 'string') continue;
    if (target.includes('*')) continue;
    assert.ok(existsSync(join(ROOT, target)), `exports target ${target} must exist`);
  }
});

test('the runtime files listed in files exist', () => {
  const required = ['index.js', 'client.js', 'cordis.patch.yml', 'icon.svg'];
  for (const file of required) {
    assert.ok(existsSync(join(ROOT, file)), `${file} must exist`);
    assert.ok(manifest.files.some((entry) => entry === file || entry.startsWith(`${file.split('/')[0]}/`)),
      `${file} must be covered by files`);
  }
});

test('the client half declares a web platform and an entry module', () => {
  assert.equal(typeof manifest.dsh.client, 'object');
  assert.equal(manifest.dsh.client.platform, 'web');
  assert.equal(manifest.exports['./client'], './client.js');
  const client = read('client.js');
  assert.match(client, /window\.__ModuleLoader__\.load\(/);
  assert.match(client, new RegExp(`id:\\s*'${manifest.name}'`));
  // The factory id must match the package name, or the module never resolves.
  assert.match(client, /factory\s*\(require\)|factory:\s*\(require\)/);
});

test('the client half registers into settings.section and cleans up', () => {
  const client = read('client.js');
  assert.match(client, /slots\.inject\('settings\.section'/);
  assert.match(client, /settings\.section/);
  assert.match(client, /ctx\.effect\(/);
});

test('the client inject list names the package that owns the settings slot', () => {
  const inject = manifest.dsh.client.inject;
  assert.ok(Array.isArray(inject), 'dsh.client.inject must be an array');
  assert.ok(inject.length > 0, 'the page should wait for the settings surface');
  assert.ok(
    inject.includes('@deepseek-ai/dsh-client-ui-settings'),
    'settings.section is declared by @deepseek-ai/dsh-client-ui-settings',
  );
  // `@deepseek-ai/dsh-client-runtime` was removed in DSH 0.3.0. The module graph
  // tolerates a name it cannot resolve, so a stale entry fails silently and only
  // costs the load-order guarantee — catch it here instead.
  assert.equal(
    inject.includes('@deepseek-ai/dsh-client-runtime'),
    false,
    'dsh-client-runtime no longer exists; do not inject it',
  );
});

test('the manifest declares the DSH releases the shell patch supports', () => {
  const range = manifest.engines?.dsh;
  assert.equal(typeof range, 'string', 'engines.dsh must be a SemVer range');
  assert.ok(range.includes('^0.2.2-rc.5'), 'the shell layout verified on 0.2.2-rc.5 is still supported');
  assert.ok(range.includes('^0.3.0-rc.2'), 'the shell layout verified on 0.3.0-rc.2 is supported');
});

test('locales declare meta.title and meta.description', () => {
  for (const locale of ['en', 'zh']) {
    const dict = JSON.parse(read(`locale/${locale}.json`));
    assert.equal(typeof dict.meta.title, 'string', `${locale} title`);
    assert.ok(dict.meta.title.length > 0, `${locale} title is not empty`);
    assert.equal(typeof dict.meta.description, 'string', `${locale} description`);
    assert.ok(dict.meta.description.length > 40, `${locale} description explains the capability`);
  }
});

test('a declared detail document and its image exist', () => {
  for (const locale of ['en', 'zh']) {
    const dict = JSON.parse(read(`locale/${locale}.json`));
    if (dict.meta.detail === undefined) continue;
    const detailPath = join(ROOT, dict.meta.detail);
    assert.ok(existsSync(detailPath), `${dict.meta.detail} must exist`);
    const detail = readFileSync(detailPath, 'utf8');
    const image = detail.match(/!\[[^\]]*\]\(([^)]+)\)/);
    assert.ok(image, `${dict.meta.detail} must reference one image`);
    const imagePath = join(dirname(detailPath), image[1]);
    assert.ok(existsSync(imagePath), `${image[1]} must exist beside the document`);
    assert.ok(statSync(imagePath).size < 5 * 1024 * 1024, `${image[1]} stays under the size limit`);
  }
});

test('the icon is a valid SVG under the size limit', () => {
  const iconPath = join(ROOT, 'icon.svg');
  assert.ok(statSync(iconPath).size < 256 * 1024);
  const svg = readFileSync(iconPath, 'utf8');
  assert.match(svg, /^<svg[\s>]/);
  assert.match(svg, /<\/svg>\s*$/);
  assert.match(svg, /viewBox="0 0 64 64"/);
});

test('the host half exports an apply function and injects commands', async () => {
  const host = await import('../index.js');
  assert.equal(typeof host.apply, 'function');
  assert.deepEqual(host.inject, ['commands']);
});

test('automatic apply is off unless the stored switch says otherwise', async () => {
  const host = await import('../index.js');
  // No entry and no config: the plugin must never patch an installation that the
  // user did not opt into.
  assert.deepEqual(await host.internals.readAutoSetting(undefined), {
    enabled: false,
    state: 'off',
    note: 'no plugin entry',
  });
  assert.equal((await host.internals.readAutoSetting({ fiber: { entry: {} } })).enabled, false);
  assert.equal(
    (await host.internals.readAutoSetting({ fiber: { entry: { config: { autoApply: true } } } }))
      .enabled,
    true,
  );
});

test('the startup pass does nothing while automatic apply is off', async () => {
  const host = await import('../index.js');
  let touched = false;
  const ctx = {
    fiber: { entry: { config: { autoApply: false } } },
    get: () => {
      touched = true;
      return undefined;
    },
    effect: () => {},
    commands: { register: () => () => {} },
  };
  // Resolving an installation would be the first side effect; an opted-out pass
  // must return before it and before any config read.
  await host.internals.runStartupApply(ctx);
  assert.equal(touched, false, 'the disabled path must not read services or write files');
});

test('turning automatic apply on requires the config editor', async () => {
  const host = await import('../index.js');
  const ctx = { fiber: { entry: {} }, get: () => undefined };
  await assert.rejects(
    () => host.internals.writeAutoSetting(ctx, true),
    /configEditor service is unavailable/,
  );
  await assert.rejects(
    () => host.internals.writeAutoSetting({ get: () => ({ edit() {} }) }, true),
    /does not expose the plugin entry/,
  );
});

test('the command advertises the automatic-apply subcommands', async () => {
  const host = await import('../index.js');
  const registered = [];
  host.apply({
    // Run the factory so the command registration actually happens, and keep the
    // disposer so the startup timer is cleared when the test ends.
    effect(factory) {
      const disposer = factory();
      return () => {
        if (typeof disposer === 'function') disposer();
      };
    },
    get: () => undefined,
    fiber: { entry: {} },
    commands: {
      register(definition) {
        registered.push(definition);
        return () => {};
      },
    },
  });
  assert.equal(registered.length, 1);
  assert.match(registered[0].input.hint, /auto on/);
  const usage = await host.internals.runCommand('nonsense', undefined);
  assert.match(usage, /auto on/);
  assert.match(usage, /auto off/);
});

test('the host half registers a slash command named tray-restart', async () => {
  const host = await import('../index.js');
  const registered = [];
  const ctx = {
    effect(factory) {
      const disposer = factory();
      return () => {
        if (typeof disposer === 'function') disposer();
      };
    },
    commands: {
      register(definition) {
        registered.push(definition);
        return () => {};
      },
    },
  };
  host.apply(ctx);
  assert.equal(registered.length, 1);
  const [definition] = registered;
  assert.equal(definition.name, 'tray-restart');
  assert.equal(typeof definition.description, 'string');
  assert.equal(typeof definition.handler, 'function');
});

test('an unknown subcommand returns usage instead of touching the archive', async () => {
  const host = await import('../index.js');
  const text = await host.internals.runCommand('nonsense');
  assert.match(text, /Usage: \/tray-restart/);
});

/** Theme aliases the installed shell actually defines. */
const VALID_TOKENS = new Set([
  '--dsw-alias-bg-base',
  '--dsw-alias-bg-layer-1',
  '--dsw-alias-bg-layer-2',
  '--dsw-alias-bg-overlay',
  '--dsw-alias-border-l1',
  '--dsw-alias-border-l2',
  '--dsw-alias-brand-primary',
  '--dsw-alias-label-primary',
  '--dsw-alias-label-secondary',
  '--dsw-alias-settings-card-fill',
  '--dsw-alias-settings-card-stroke',
  '--dsw-alias-state-error-primary',
  '--dsw-alias-state-idle-primary',
  '--dsw-alias-state-success-primary',
  '--dsw-alias-state-warn-primary',
  '--dsw-radius-xl',
  '--dsw-specific-sidebar-fill',
]);

test('the client uses only theme tokens the shell defines', () => {
  const client = read('client.js');
  const used = [...new Set([...client.matchAll(/--dsw-[a-z0-9-]+/g)].map((match) => match[0]))];
  assert.ok(used.length > 0, 'the page should style with theme tokens');
  const unknown = used.filter((token) => !VALID_TOKENS.has(token));
  // An unresolved var() is invalid at computed-value time, which silently drops
  // whole shorthands such as `border`, so an invented name is a real defect.
  assert.deepEqual(unknown, [], `unknown theme tokens: ${unknown.join(', ')}`);
});

test('the client declares no literal colours', () => {
  const client = read('client.js');
  const hex = client.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
  assert.deepEqual(hex, [], 'literal colours belong in artwork, not UI CSS');
  assert.equal(/rgba?\(/.test(client), false, 'literal rgb() colours are not allowed');
});

test('the client imports no Harness Client package', () => {
  const client = read('client.js');
  assert.equal(/require\(\s*['"]@deepseek-ai\//.test(client), false);
});

test('every dictionary key used by the page exists in both locales', () => {
  const client = read('client.js');
  const used = [...new Set([...client.matchAll(/\bt\('([a-zA-Z0-9]+)'\)/g)].map((m) => m[1]))];
  assert.ok(used.length > 0, 'the page should read text through the translate function');
  for (const language of ['en', 'zh']) {
    const block = client.match(new RegExp(`\\b${language}:\\s*\\{([\\s\\S]*?)\\n      \\},`));
    assert.ok(block, `${language} dictionary must exist`);
    for (const key of used) {
      assert.match(block[1], new RegExp(`\\b${key}:`), `${language} is missing "${key}"`);
    }
  }
});

test('the client does not use a pre-formatted code block', () => {
  const client = read('client.js');
  // `white-space: pre` plus space padding overflows narrow settings panels.
  assert.equal(/white-space:\s*pre\s*;/.test(client), false);
});

test('the feature image draws no separator between restart and quit', () => {
  // The patch inserts the Restart row immediately before Quit, so the shipped
  // menu has exactly one separator (between Open and Restart).
  const svg = read('docs/preview.svg');
  const separators = svg.match(/<line/g) ?? [];
  assert.equal(separators.length, 1, 'the real patched menu has one separator');
});
