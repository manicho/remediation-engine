import { describe, expect, it } from 'vitest';
import * as api from '../../src/policy/index.ts';

describe('policy module', () => {
  it('exposes its public API', () => {
    expect(api.MODULE_NAME).toBe('policy');
  });
});
