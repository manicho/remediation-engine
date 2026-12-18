import { describe, expect, it } from 'vitest';
import * as api from '../../src/analyzers/index.ts';

describe('analyzers module', () => {
  it('exposes its public API', () => {
    expect(api.MODULE_NAME).toBe('analyzers');
  });
});
