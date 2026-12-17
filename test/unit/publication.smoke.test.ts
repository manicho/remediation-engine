import { describe, expect, it } from 'vitest';
import * as api from '../../src/publication/index.ts';

describe('publication module', () => {
  it('exposes its public API', () => {
    expect(api.MODULE_NAME).toBe('publication');
  });
});
