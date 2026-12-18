/**
 * Approximate gitignore-style matching for `paths.exclude`: a pattern without a slash matches any
 * path segment (or the file name for glob patterns); a pattern with a slash matches a path prefix.
 */
function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]');
  return new RegExp(`^${escaped}$`);
}

export function isExcluded(path: string, patterns: readonly string[]): boolean {
  const segments = path.split('/');
  return patterns.some((raw) => {
    const pattern = raw.replace(/^\.?\//, '').replace(/\/+$/, '');
    if (pattern === '') return false;
    if (pattern.includes('/')) {
      const prefix = pattern.replace(/\*\*/g, '*');
      return globToRegExp(prefix).test(path) || path === pattern || path.startsWith(`${pattern}/`);
    }
    const re = globToRegExp(pattern);
    return segments.some((s) => re.test(s));
  });
}
