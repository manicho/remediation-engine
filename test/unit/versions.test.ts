import { describe, expect, it } from 'vitest';
import {
  classifyJump,
  compareVersions,
  isPrerelease,
  parseVersion,
  specStyle,
} from '../../src/domain/index.ts';

describe('versions', () => {
  it('parses plain, prerelease and build versions and rejects the rest', () => {
    expect(parseVersion('1.2.3')).toMatchObject({ major: 1, minor: 2, patch: 3 });
    expect(parseVersion('1.2.3-beta.1+build')?.prerelease).toEqual(['beta', '1']);
    expect(parseVersion('1.2')).toBeNull();
    expect(parseVersion('latest')).toBeNull();
    expect(isPrerelease('2.0.0-rc.1')).toBe(true);
    expect(isPrerelease('2.0.0')).toBe(false);
  });

  it('orders by semver precedence', () => {
    const sorted = ['1.10.0', '1.2.0', '1.2.0-rc.1', '1.2.0-beta', '0.9.9', '1.2.1'].sort(
      compareVersions,
    );
    expect(sorted).toEqual(['0.9.9', '1.2.0-beta', '1.2.0-rc.1', '1.2.0', '1.2.1', '1.10.0']);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
  });

  it.each([
    ['4.17.20', '4.17.21', 'patch'],
    ['4.17.20', '4.18.0', 'minor'],
    ['4.17.20', '5.0.0', 'major'],
    ['0.2.1', '0.2.4', 'patch'],
    ['0.2.1', '0.3.0', 'major'],
    ['1.0.0', '1.0.0', 'none'],
  ])('classifies %s → %s as %s (0.x minor counts as major)', (from, to, jump) => {
    expect(classifyJump(from, to)).toBe(jump);
  });

  it.each([
    ['^4.17.20', 'caret'],
    ['~1.2.0', 'tilde'],
    ['1.2.0', 'exact'],
    ['>=1.0.0 <2', 'in-range'],
    ['*', 'in-range'],
    ['1.x', 'in-range'],
    ['latest', null],
    ['npm:other@1.0.0', null],
    ['git+https://example.com/x.git', null],
    ['file:../x', null],
    ['', null],
  ])('reads the specifier style of "%s" as %s', (spec, style) => {
    expect(specStyle(spec)).toBe(style);
  });
});
