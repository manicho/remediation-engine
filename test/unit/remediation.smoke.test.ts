import { describe, expect, it } from 'vitest';
import * as api from '../../src/remediation/index.ts';

describe('remediation module', () => {
  it('exposes its public API', () => {
    expect(api.MODULE_NAME).toBe('remediation');
  });
});
