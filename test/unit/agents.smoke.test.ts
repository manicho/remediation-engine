import { describe, expect, it } from 'vitest';
import * as api from '../../src/agents/index.ts';

describe('agents module', () => {
  it('exposes its public API', () => {
    expect(api.MODULE_NAME).toBe('agents');
  });
});
