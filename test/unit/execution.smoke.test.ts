import { describe, expect, it } from 'vitest';
import * as api from '../../src/execution/index.ts';

describe('execution module', () => {
  it('exposes its public API', () => {
    expect(api.MODULE_NAME).toBe('execution');
  });
});
