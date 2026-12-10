/**
 * The patch this tool applies to `lib/main.js` of the DeepSeek Harness desktop shell.
 *
 * Two independent edits add one tray context-menu item that relaunches the app:
 *
 *   A. the tray menu template gains a "Restart" row above "Quit";
 *   B. the DesktopTray options gain a `restart` callback.
 *
 * The menu row reuses `messages.restartApplication`, which the shell already
 * ships in every locale it supports, so no locale table needs editing.
 *
 * The edits only insert text. `replaceEntry` rewrites the archive header so the
 * entry's new size and every following entry's shifted offset stay consistent.
 */

/** Indentation used by the surrounding generated source. */
const I = '\t';

/** The menu row inserted above "Quit". */
const MENU_ROW = [
  `${I.repeat(3)}{`,
  `${I.repeat(4)}label: messages.restartApplication,`,
  `${I.repeat(4)}click: () => {`,
  `${I.repeat(5)}this.options.restart();`,
  `${I.repeat(4)}}`,
  `${I.repeat(3)}},`,
].join('\n');

/** The tray option inserted after `quit`. */
const RESTART_OPTION = [
  `${I.repeat(3)}restart: () => {`,
  `${I.repeat(4)}app.relaunch();`,
  `${I.repeat(4)}quitWithoutConfirmation();`,
  `${I.repeat(3)}}`,
].join('\n');

/**
 * Describe the two edits.
 *
 * `find` must occur exactly once in the target file; `replace` is the text that
 * takes its place. `unpatch` reverses it, so applying and removing the patch is
 * byte-for-byte lossless.
 */
export const EDITS = [
  {
    id: 'tray-menu-row',
    description: 'Insert a Restart row above Quit in the tray context menu',
    find: `${I.repeat(3)}{\n${I.repeat(4)}label: messages.quitApplication,`,
    replace: `${MENU_ROW}\n${I.repeat(3)}{\n${I.repeat(4)}label: messages.quitApplication,`,
  },
  {
    id: 'tray-restart-option',
    description: 'Give DesktopTray a restart callback that relaunches the app',
    find: `${I.repeat(3)}quit: () => {\n${I.repeat(4)}app.quit();\n${I.repeat(3)}}\n${I.repeat(2)}});`,
    replace: [
      `${I.repeat(3)}quit: () => {`,
      `${I.repeat(4)}app.quit();`,
      `${I.repeat(3)}},`,
      RESTART_OPTION,
      `${I.repeat(2)}});`,
    ].join('\n'),
  },
];

/** Markers that are present only after the patch has been applied. */
export const APPLIED_MARKERS = [
  'label: messages.restartApplication,',
  'this.options.restart();',
  'app.relaunch();',
];

/**
 * Whether the target text already carries the patch.
 * @param {string} text
 */
export function isPatched(text) {
  return APPLIED_MARKERS.every((marker) => text.includes(marker));
}

/**
 * Apply every edit.
 * @param {string} text
 * @returns {{ text: string, applied: string[], skipped: string[] }}
 */
export function patchText(text) {
  if (isPatched(text)) {
    return { text, applied: [], skipped: EDITS.map((edit) => edit.id) };
  }
  let next = text;
  const applied = [];
  for (const edit of EDITS) {
    const occurrences = countOccurrences(next, edit.find);
    if (occurrences === 0) {
      throw new Error(
        `anchor for "${edit.id}" not found; this DSH build does not match the supported layout`,
      );
    }
    if (occurrences > 1) {
      throw new Error(`anchor for "${edit.id}" is ambiguous (${occurrences} matches)`);
    }
    next = next.replace(edit.find, edit.replace);
    applied.push(edit.id);
  }
  if (!isPatched(next)) throw new Error('edits were applied but the expected markers are missing');
  return { text: next, applied, skipped: [] };
}

/**
 * Remove the patch, restoring the original text exactly.
 * @param {string} text
 */
export function unpatchText(text) {
  if (!isPatched(text)) {
    return { text, applied: [], skipped: EDITS.map((edit) => edit.id) };
  }
  let next = text;
  const applied = [];
  for (const edit of EDITS) {
    const occurrences = countOccurrences(next, edit.replace);
    if (occurrences !== 1) {
      throw new Error(
        `patched anchor for "${edit.id}" is not unique (${occurrences} matches); refusing to guess`,
      );
    }
    next = next.replace(edit.replace, edit.find);
    applied.push(edit.id);
  }
  if (isPatched(next)) throw new Error('patch was not fully removed');
  return { text: next, applied, skipped: [] };
}

/** Count non-overlapping occurrences of `needle` in `haystack`. */
function countOccurrences(haystack, needle) {
  return haystack.split(needle).length - 1;
}
