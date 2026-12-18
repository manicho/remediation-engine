import { describe, expect, it } from 'vitest';
import * as api from '../../src/verification/index.ts';

describe('verification module', () => {
  it('exposes its public API', () => {
    expect(api.MODULE_NAME).toBe('verification');
  });
});
