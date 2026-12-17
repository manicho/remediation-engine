import { describe, expect, it } from 'vitest';
import * as api from '../../src/domain/index.ts';

describe('domain module', () => {
  it('exposes its public API', () => {
    expect(api.MODULE_NAME).toBe('domain');
  });
});

describe('run modes', async () => {
  const { RUN_MODES, isRunMode } = await import('../../src/domain/index.ts');
  it('knows the six modes', () => {
    expect(RUN_MODES).toHaveLength(6);
    expect(isRunMode('analyze')).toBe(true);
    expect(isRunMode('nope')).toBe(false);
  });
});
