import { describe, expect, it } from 'vitest';
import * as api from '../../src/audit/index.ts';

describe('audit module', () => {
  it('exposes its public API', () => {
    expect(api.MODULE_NAME).toBe('audit');
  });
});
