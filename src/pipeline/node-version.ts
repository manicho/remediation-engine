import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

const isFile = (path: string): Promise<boolean> =>
  stat(path).then(
    (s) => s.isFile(),
    () => false,
  );

async function declaresEngine(manifestPath: string): Promise<boolean> {
  try {
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
      engines?: { node?: unknown };
    } | null;
    const range = manifest?.engines?.node;
    return typeof range === 'string' && range.trim() !== '';
  } catch {
    return false;
  }
}

/**
 * The file that says which Node.js the projects with fixes need, relative to `checkoutDir`, or ''
 * when none does. For each project the closest directory wins, from its own up to the root. One
 * version serves the whole run, so the repository root goes before the other projects (ADR-050).
 */
export async function nodeVersionFile(
  checkoutDir: string,
  projects: readonly string[],
): Promise<string> {
  for (const project of projects) {
    const parts = project === '' ? [] : project.split('/');
    for (let depth = parts.length; depth >= 0; depth--) {
      const at = (name: string): string => [...parts.slice(0, depth), name].join('/');
      for (const name of ['.nvmrc', '.node-version']) {
        if (await isFile(join(checkoutDir, at(name)))) return at(name);
      }
      if (await declaresEngine(join(checkoutDir, at('package.json')))) return at('package.json');
    }
  }
  return '';
}
