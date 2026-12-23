import { describe, expect, it } from 'vitest';
import { SQLI_CASE_CLASSES } from '../../src/domain/index.ts';
import { applyProposal, assessSqli } from '../../src/remediation/index.ts';
import { hasSecretLiteral, syntaxError } from '../../src/shared/index.ts';
import { checkParameterization, precheckSqliProposal } from '../../src/verification/index.ts';
import { findingAt } from '../helpers/sqli.ts';
import { CASE_KINDS } from '../quality/case-format.ts';
import type { ExtendedCase } from '../quality/case-format.ts';
import { sourceOf } from '../quality/sqli-cases.ts';
import { EXTENDED_PUBLIC_CASES, loadCases } from '../quality/sqli-extended.ts';

/**
 * Offline checks of the enlarged quality set (ADR-034). `RESERVED_CASES` points at the reserved
 * part when it is checked out locally; CI only has the public part.
 */
const reservedPath = process.env['RESERVED_CASES'];
const SETS: [string, readonly ExtendedCase[], number][] = [
  ['public', EXTENDED_PUBLIC_CASES, 70],
  ...(reservedPath
    ? [['reserved', loadCases(reservedPath), 30] as [string, ExtendedCase[], number]]
    : []),
];

function assess(c: ExtendedCase) {
  const source = sourceOf(c);
  const assessed = assessSqli(findingAt(c, source), source, 30);
  if (!('context' in assessed)) throw new Error(`${c.id}: ${assessed.facts.code}`);
  return { source, plan: assessed.facts.plan, context: assessed.context };
}

describe.each(SETS)('enlarged quality set, %s part', (_name, cases, size) => {
  it('has the size of D2, unique ids and every case type', () => {
    expect(cases.length).toBe(size);
    expect(new Set(cases.map((c) => c.id)).size).toBe(size);
    for (const kind of CASE_KINDS) {
      expect(
        cases.some((c) => c.kind === kind),
        kind,
      ).toBe(true);
    }
    expect(cases.filter((c) => c.expected === 'declined').length).toBeGreaterThanOrEqual(6);
  });

  it('covers every case class of the routing, with cases to fix and to decline', () => {
    for (const expected of ['proposed', 'declined']) {
      const classes = new Set(
        cases.filter((c) => c.expected === expected).map((c) => assess(c).context.caseClass),
      );
      expect([...classes].sort(), expected).toEqual([...SQLI_CASE_CLASSES].sort());
    }
  });

  it.each(cases.map((c) => [c.id, c] as const))(
    '%s passes the pre-checks and quotes its call',
    (_id, c) => {
      expect(syntaxError(c.file, sourceOf(c))).toBeNull();
      expect(hasSecretLiteral(c.file, sourceOf(c))).toBe(false);
      const { context } = assess(c);
      expect(context.request.call).toBe(c.call);
      const { code } = context.request.region;
      expect(code.slice(context.callOffset, context.callOffset + c.call.length)).toBe(c.call);
    },
  );

  it.each(cases.filter((c) => c.expected === 'proposed').map((c) => [c.id, c] as const))(
    '%s: the reference answer passes V4',
    (_id, c) => {
      const { source, plan, context } = assess(c);
      const answer = context.request.region.code.replace(c.call, () => c.fixed as string);
      const patched = applyProposal(source, source, plan, answer);
      expect(
        checkParameterization(c.file, source, patched, plan.callRange.start, c.driver),
      ).toEqual({ ok: true });
    },
  );

  it.each(cases.map((c) => [c.id, c] as const))(
    '%s: the pre-check of the routing judges like verification',
    (_id, c) => {
      const { context } = assess(c);
      const { code } = context.request.region;
      // The function as it is: nothing parameterized, so V4 must fail on the region alone.
      expect(precheckSqliProposal(context, code).ok).toBe(false);
      if (c.fixed !== undefined) {
        const answer = code.replace(c.call, () => c.fixed as string);
        expect(precheckSqliProposal(context, answer)).toEqual({ ok: true });
      }
    },
  );
});

it('has at least five cases to decline in every class (ADR-037)', () => {
  const declined = SETS.flatMap(([, cases]) => cases.filter((c) => c.expected === 'declined'));
  const perClass = new Map<string, number>();
  for (const c of declined) {
    const { caseClass } = assess(c).context;
    perClass.set(caseClass, (perClass.get(caseClass) ?? 0) + 1);
  }
  // The public part alone holds three of the five.
  const least = reservedPath ? 5 : 3;
  expect(SQLI_CASE_CLASSES.filter((k) => (perClass.get(k) ?? 0) < least)).toEqual([]);
});

it('keeps the reserved part out of the public one', () => {
  if (!reservedPath) return;
  const reserved = loadCases(reservedPath);
  const publicIds = new Set(EXTENDED_PUBLIC_CASES.map((c) => c.id));
  const publicCode = new Set(EXTENDED_PUBLIC_CASES.map((c) => c.code));
  expect(reserved.filter((c) => publicIds.has(c.id) || publicCode.has(c.code))).toEqual([]);
});
