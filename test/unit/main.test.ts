import { describe, expect, it, vi } from 'vitest';
import { RUN_MODES } from '../../src/domain/index.ts';
import { main } from '../../src/main.ts';

const IMPLEMENTED = ['analyze', 'verify-static', 'verify-dynamic', 'publish', 'cleanup'];

describe('main dispatch', () => {
  it.each(RUN_MODES.filter((m) => !IMPLEMENTED.includes(m)))(
    'runs mode %s as a no-op until its milestone',
    async (mode) => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      await expect(main({ INPUT_MODE: mode })).resolves.toBe(0);
      log.mockRestore();
    },
  );

  it.each(IMPLEMENTED)('fails closed when mode %s has no GitHub context', async (mode) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await expect(main({ INPUT_MODE: mode })).resolves.toBe(1);
    log.mockRestore();
  });

  it('rejects an unknown mode', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await expect(main({ INPUT_MODE: 'bogus' })).resolves.toBe(1);
    log.mockRestore();
  });
});
