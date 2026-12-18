import { maskText } from './masking.ts';

/** Escapes a message for GitHub Actions workflow commands. */
function escapeData(s: string): string {
  return s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

export interface Logger {
  debug(message: string): void;
  info(message: string): void;
  warning(message: string): void;
  error(message: string): void;
  group<T>(title: string, fn: () => Promise<T>): Promise<T>;
}

/** Logger writing masked lines and GitHub Actions workflow commands to stdout. */
export function createLogger(write: (line: string) => void = (l) => console.log(l)): Logger {
  const out = (line: string): void => write(maskText(line));
  return {
    debug: (m) => out(`::debug::${escapeData(m)}`),
    info: (m) => out(m),
    warning: (m) => out(`::warning::${escapeData(m)}`),
    error: (m) => out(`::error::${escapeData(m)}`),
    async group(title, fn) {
      out(`::group::${escapeData(title)}`);
      try {
        return await fn();
      } finally {
        out('::endgroup::');
      }
    },
  };
}
