import { describe, expect, it } from 'vitest';
import * as api from '../../src/github/index.ts';

describe('github module', () => {
  it('exposes its public API', () => {
    expect(api.MODULE_NAME).toBe('github');
  });
});
