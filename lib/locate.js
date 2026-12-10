/**
 * Locate the DeepSeek Harness desktop installation this tool should patch.
 *
 * A packaged Desktop install keeps the Electron shell in `resources/app.asar`.
 * Development builds and `dsh web` installations have no such archive, so they
 * are reported as unsupported rather than guessed at.
 */

import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** Places a candidate installation may sit, relative to a search root. */
const CANDIDATE_LAYOUTS = ['.', 'resources'];

/** Depth to climb from each root while looking for an installation. */
const MAX_CLIMB = 5;

/**
 * Check whether a directory is a DSH Desktop resources directory.
 * @param {string} resourcesDir
 * @returns {{ resourcesDir: string, asarPath: string, size: number } | undefined}
 */
function inspectResources(resourcesDir) {
  const asarPath = join(resourcesDir, 'app.asar');
  if (!existsSync(asarPath)) return undefined;
  const stat = statSync(asarPath);
  if (!stat.isFile()) return undefined;
  return { resourcesDir, asarPath, size: stat.size };
}

/**
 * Candidate resources directories, in search order.
 * @param {string | undefined} explicitPath
 * @param {string[]} extraRoots - Additional roots, such as the plugin's own package.
 * @returns {string[]}
 */
function candidateDirectories(explicitPath, extraRoots) {
  const roots = [];
  if (explicitPath !== undefined && explicitPath !== '') roots.push(resolve(explicitPath));
  if (process.env.DSH_APP_DIR) roots.push(resolve(process.env.DSH_APP_DIR));
  // The Host child process always knows where its own runtime lives, so climbing
  // from there reaches `<install>/resources` even when execPath is a launcher.
  if (process.env.DSH_INSTALL_DIR) roots.push(resolve(process.env.DSH_INSTALL_DIR));
  roots.push(process.cwd(), dirname(process.execPath));
  for (const extra of extraRoots) roots.push(resolve(extra));

  const candidates = [];
  const seen = new Set();
  for (const root of roots) {
    let dir = root;
    for (let depth = 0; depth <= MAX_CLIMB; depth += 1) {
      for (const layout of CANDIDATE_LAYOUTS) {
        const candidate = layout === '.' ? dir : join(dir, layout);
        const key = candidate.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          candidates.push(candidate);
        }
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return candidates;
}

/**
 * Every installation this tool can see.
 * @param {string | undefined} explicitPath - Path from `--app`.
 * @param {string[]} [extraRoots] - Additional search roots.
 * @returns {Array<{ resourcesDir: string, asarPath: string, size: number }>}
 */
export function findInstallations(explicitPath, extraRoots = []) {
  const found = [];
  for (const candidate of candidateDirectories(explicitPath, extraRoots)) {
    const hit = inspectResources(candidate);
    if (hit !== undefined) found.push(hit);
  }
  return found;
}

/**
 * Resolve exactly one installation, or explain what to pass instead.
 * @param {string | undefined} explicitPath - Path from `--app`.
 * @param {string[]} [extraRoots] - Additional search roots.
 * @returns {{ resourcesDir: string, asarPath: string, size: number }}
 */
export function requireInstallation(explicitPath, extraRoots = []) {
  const found = findInstallations(explicitPath, extraRoots);
  if (found.length === 0) {
    throw new Error(
      [
        'No DeepSeek Harness desktop installation found (no resources/app.asar).',
        'Pass the directory that contains app.asar, for example:',
        '  node bin/dsh-tray-restart.js status --app "C:\\Program Files\\DeepSeek Harness\\resources"',
      ].join('\n'),
    );
  }
  if (found.length > 1 && explicitPath === undefined) {
    const list = found.map((item) => `  ${item.resourcesDir}`).join('\n');
    throw new Error(
      [
        'More than one DeepSeek Harness installation was found; choose one with --app:',
        list,
      ].join('\n'),
    );
  }
  return found[0];
}
