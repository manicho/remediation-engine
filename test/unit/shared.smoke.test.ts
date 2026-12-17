import { describe, expect, it } from 'vitest';
import * as api from '../../src/shared/index.ts';

describe('shared module', () => {
  it('exposes its public API', () => {
    expect(api.MODULE_NAME).toBe('shared');
  });
});
