import { describe, expect, it } from 'vitest';
import * as api from '../../src/delta/index.ts';

describe('delta module', () => {
  it('exposes its public API', () => {
    expect(api.MODULE_NAME).toBe('delta');
  });
});
