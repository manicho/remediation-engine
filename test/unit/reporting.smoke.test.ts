import { describe, expect, it } from 'vitest';
import * as api from '../../src/reporting/index.ts';

describe('reporting module', () => {
  it('exposes its public API', () => {
    expect(api.MODULE_NAME).toBe('reporting');
  });
});
