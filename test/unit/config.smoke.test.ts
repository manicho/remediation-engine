import { describe, expect, it } from 'vitest';
import * as api from '../../src/config/index.ts';

describe('config module', () => {
  it('exposes its public API', () => {
    expect(api.MODULE_NAME).toBe('config');
  });
});
