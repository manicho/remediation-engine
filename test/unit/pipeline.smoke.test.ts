import { describe, expect, it } from 'vitest';
import * as api from '../../src/pipeline/index.ts';

describe('pipeline module', () => {
  it('exposes its public API', () => {
    expect(api.MODULE_NAME).toBe('pipeline');
  });
});
