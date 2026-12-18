import { EngineError } from '../shared/index.ts';

interface Hunk {
  readonly oldStart: number;
  readonly oldCount: number;
  readonly lines: readonly string[];
}

function parseHunks(sectionLines: readonly string[]): Hunk[] {
  const hunks: Hunk[] = [];
  let current: { oldStart: number; oldCount: number; lines: string[] } | undefined;
  for (const line of sectionLines) {
    const h = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/.exec(line);
    if (h) {
      current = {
        oldStart: Number(h[1]),
        oldCount: h[2] === undefined ? 1 : Number(h[2]),
        lines: [],
      };
      hunks.push(current);
    } else if (current) current.lines.push(line);
  }
  return hunks;
}

function splitLines(text: string): { lines: string[]; eol: boolean } {
  if (text === '') return { lines: [], eol: false };
  const eol = text.endsWith('\n');
  const lines = text.split('\n');
  if (eol) lines.pop();
  return { lines, eol };
}

function applyToText(path: string, original: string, hunks: readonly Hunk[]): string {
  const old = splitLines(original);
  const out: string[] = [];
  let pos = 0;
  let touchedEnd = false;
  let markerOnNewSide = false;
  const bad = (why: string): never => {
    throw new EngineError('INTERNAL_ERROR', `The patch does not apply to ${path}: ${why}.`);
  };
  for (const hunk of hunks) {
    const start = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1;
    if (start < pos || start > old.lines.length) bad('hunks are out of order or out of range');
    while (pos < start) out.push(old.lines[pos++] as string);
    let previous = '';
    for (const raw of hunk.lines) {
      const kind = raw[0] ?? '';
      const text = raw.slice(1);
      if (kind === ' ' || kind === '-') {
        if (old.lines[pos] !== text) bad(`line ${pos + 1} does not match`);
        if (kind === ' ') out.push(text);
        pos++;
      } else if (kind === '+') {
        out.push(text);
      } else if (kind === '\\') {
        if (previous === '+' || previous === ' ') markerOnNewSide = true;
      } else if (raw !== '') {
        bad(`unexpected diff line "${raw.slice(0, 20)}"`);
      }
      if (kind !== '\\') previous = kind;
    }
    if (pos >= old.lines.length) touchedEnd = true;
  }
  while (pos < old.lines.length) out.push(old.lines[pos++] as string);
  const eol = touchedEnd ? !markerOnNewSide : old.eol;
  return out.length === 0 ? '' : `${out.join('\n')}${eol ? '\n' : ''}`;
}

/**
 * Applies a text-only unified diff (as produced by `git diff` for modified files) to the given
 * file contents. Strict: context and removed lines must match exactly; there is no fuzz.
 * Returns the new content of every file the diff touches.
 */
export function applyUnifiedDiff(
  contents: Readonly<Record<string, string>>,
  diff: string,
): Record<string, string> {
  const result: Record<string, string> = {};
  const sections = diff.split(/^(?=diff --git )/m).filter((s) => s.startsWith('diff --git '));
  if (sections.length === 0) throw new EngineError('INTERNAL_ERROR', 'The patch contains no file.');
  for (const section of sections) {
    const lines = section.split('\n');
    const header = /^diff --git a\/(.+) b\/(.+)$/.exec(lines[0] ?? '');
    if (!header || header[1] !== header[2]) {
      throw new EngineError(
        'INTERNAL_ERROR',
        'The patch contains a rename or an unreadable header.',
      );
    }
    const path = header[2] as string;
    if (
      lines.some((l) =>
        /^(new|deleted) file mode |^(old|new) mode |^Binary files |^GIT binary patch/.test(l),
      )
    ) {
      throw new EngineError('INTERNAL_ERROR', `The patch changes the type of ${path}.`);
    }
    const original = contents[path];
    if (original === undefined) throw new EngineError('INTERNAL_ERROR', `No content for ${path}.`);
    result[path] = applyToText(path, original, parseHunks(lines));
  }
  return result;
}
