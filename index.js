/**
 * Host half of the dsh-tray-restart bundle.
 *
 * Registers the `/tray-restart` slash command and, when the user has turned it
 * on, applies the patch automatically at startup.
 *
 * Why a shell patch and not a UI plugin: the tray icon is created by the
 * Electron main process. Host and Client plugins both run outside it, and the
 * shell exposes no IPC channel for adding tray rows or relaunching the app, so
 * the only way to add the item is to edit the packaged `app.asar`.
 *
 * Why automatic application is safe: the writer appends the patched file at the
 * end of the archive and only repoints that one entry, so a running DSH process
 * — which cached the archive header at startup — keeps reading every other file
 * from the position it already knows. The row itself still appears only after
 * the next start, because the tray menu is built once during startup.
 *
 * @module dsh-tray-restart
 */

import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { findInstallations } from './lib/locate.js';
import {
  EDITS,
  applyPatch,
  describeInstallation,
  restorePatch,
} from './lib/state.js';

export const name = 'tray-restart';

/**
 * `configEditor` is optional: without it the plugin still reports state, but it
 * cannot persist the automatic-apply switch, so it says so instead of pretending.
 */
export const inject = ['commands'];

const USAGE = [
  'Usage: /tray-restart [status|apply|restore|auto on|auto off]',
  '  status    Show whether the tray patch is applied (default).',
  '  apply     Back up app.asar and add the tray "Restart" item.',
  '  restore   Put the original app.asar back.',
  '  auto on   Apply the patch automatically at every start.',
  '  auto off  Stop applying it automatically.',
].join('\n');

/** Where this bundle lives, used as one installation search root. */
const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** Delay before the startup pass, so the UI is up before the archive is written. */
const STARTUP_DELAY_MS = 4000;

/** Config field that stores the automatic-apply switch. */
const AUTO_FIELD = 'autoApply';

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
async function reportStatus(ctx, config) {
  const installation = resolveInstallation();
  const info = await describeInstallation(installation.resourcesDir);
  const auto = await readAutoSetting(ctx, config);
  const backupLine = info.backupExists
    ? `${info.backupPath}${info.backupUsable ? '' : ` (unusable: ${info.backupReason})`}`
    : 'none';
  return [
    `Installation: ${info.resourcesDir}`,
    `Archive: ${info.asarPath} (${info.archiveSize.toLocaleString()} bytes)`,
    `Shell: ${info.shell === undefined ? 'unknown' : `${info.shell.name} ${info.shell.version ?? '(unknown)'}`}`,
    `Tray patch: ${info.patched ? 'applied' : 'not applied'}`,
    `Backup: ${backupLine}`,
    `Automatic apply: ${auto.state}${auto.note === undefined ? '' : ` (${auto.note})`}`,
    '',
    info.patched
      ? 'Right-click the tray icon to use Restart. A DSH update replaces app.asar, so the patch is gone after an upgrade until it is applied again.'
      : 'Run /tray-restart apply, then quit and restart DeepSeek Harness once.',
  ].join('\n');
}

/**
 * Read the stored switch.
 *
 * `configEditor` is the documented way for a plugin to persist its own settings,
 * and reading the live entry's config is how the current value is known.
 */
async function readAutoSetting(ctx, config) {
  const entry = ctx?.fiber?.entry;
  // Prefer the config this activation received; fall back to the entry's raw
  // config so a command still answers when the row was loaded without one.
  const current =
    config ?? entry?.options?.config ?? entry?.config ?? {};
  const enabled = current[AUTO_FIELD] === true;
  return { enabled, state: enabled ? 'on' : 'off' };
}

/** Persist the switch through the config editor, or explain why it cannot. */
async function writeAutoSetting(ctx, enabled) {
  const entry = ctx?.fiber?.entry;
  if (entry === undefined) {
    throw new Error('this profile does not expose the plugin entry, so the setting cannot be saved');
  }
  const editor = ctx.get('configEditor');
  if (editor === undefined) {
    throw new Error(
      'the configEditor service is unavailable, so the automatic-apply setting cannot be saved',
    );
  }
  await editor.edit(entry, (current) => ({ ...current, [AUTO_FIELD]: enabled }));
}

/** Apply the patch and describe what happened. */
async function applyAndDescribe() {
  const installation = resolveInstallation();
  const result = await applyPatch(installation.resourcesDir, { strategy: 'append' });
  if (result.alreadyApplied) {
    return 'The tray patch is already applied; nothing to do.';
  }
  return [
    `Backup: ${result.backupNote}`,
    `Patched: lib/main.js (${result.oldSize} -> ${result.newSize} bytes)`,
    'Verified: the archive re-reads with the tray patch present',
    '',
    'Quit DeepSeek Harness completely, then start it again.',
    'Right-click the tray icon and choose Restart.',
  ].join('\n');
}

/** Put the original archive back and describe what happened. */
async function restoreAndDescribe() {
  const installation = resolveInstallation();
  const result = await restorePatch(installation.resourcesDir);
  if (!result.changed) return `${result.reason}.`;
  return [
    `Restored: ${result.asarPath}`,
    'Quit DeepSeek Harness completely and start it again.',
  ].join('\n');
}

/**
 * Execute one `/tray-restart` invocation.
 * @param {string} rawInput - Everything the user typed after the command name.
 * @param {object} [ctx] - Plugin context, needed by the `auto` subcommands.
 */
async function runCommand(rawInput, ctx, config) {
  const input = rawInput.trim().toLowerCase();
  if (input === '' || input === 'status') return reportStatus(ctx, config);
  if (input === 'apply') return applyAndDescribe();
  if (input === 'restore') return restoreAndDescribe();

  const auto = input.match(/^auto(?:\s+(on|off|status))?$/);
  if (auto !== null) {
    const action = auto[1] ?? 'status';
    if (action === 'status') {
      const setting = await readAutoSetting(ctx, config);
      return `Automatic apply is ${setting.state}.`;
    }
    const enabled = action === 'on';
    await writeAutoSetting(ctx, enabled);
    return enabled
      ? [
          'Automatic apply is on.',
          '',
          'At every start this bundle now re-applies the tray patch when it is missing,',
          'including right after a DSH update replaced app.asar. The write happens a few',
          'seconds after startup and never blocks the interface.',
        ].join('\n')
      : 'Automatic apply is off. Run /tray-restart apply yourself when you want the patch.';
  }

  return USAGE;
}

/**
 * Apply the patch in the background when the switch is on.
 *
 * Failures are logged rather than surfaced: this runs during startup, and a
 * modal error for a cosmetic tray row would be worse than a missing row.
 */
async function runStartupApply(ctx, config) {
  const setting = await readAutoSetting(ctx, config);
  if (!setting.enabled) return;

  const installation = resolveInstallation();
  const info = await describeInstallation(installation.resourcesDir);
  if (info.patched) {
    console.info('tray-restart: the tray patch is already applied');
    return;
  }
  const result = await applyPatch(installation.resourcesDir, { strategy: 'append' });
  if (result.changed) {
    console.info(
      `tray-restart: applied the tray patch (${result.oldSize} -> ${result.newSize} bytes); ` +
        'the Restart row appears on the next start',
    );
  }
}

/**
 * Register the slash command and, when enabled, the startup pass.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx, config) {
  ctx.effect(
    () =>
      ctx.commands.register({
        name: 'tray-restart',
        description: 'Add a Restart item to the DeepSeek Harness tray menu',
        input: { hint: '[status|apply|restore|auto on|auto off]' },
        async handler(invocation) {
          try {
            const text = await runCommand(invocation.rawInput, ctx, config);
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

  // The timer is owned by this effect, so disposing the plugin cancels a pass
  // that has not run yet.
  const timer = setTimeout(() => {
    runStartupApply(ctx, config).catch((error) => {
      console.warn('tray-restart: the automatic apply failed:', error?.message ?? error);
    });
  }, STARTUP_DELAY_MS);
  if (typeof timer.unref === 'function') timer.unref();
  ctx.effect(() => () => clearTimeout(timer), 'tray-restart startup apply');
}

/** Exported for the CLI and tests; not part of the plugin surface. */
export const internals = {
  runCommand,
  reportStatus,
  applyAndDescribe,
  restoreAndDescribe,
  readAutoSetting,
  writeAutoSetting,
  runStartupApply,
  resolveInstallation,
  EDITS,
  existsSync,
};
