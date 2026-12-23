import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { normalizeSql, parameterize } from '../domain/index.ts';
import type {
  Finding,
  SqlDriver,
  SqliContext,
  SqliRemediation,
  VerificationReasonCode,
  VerificationResult,
} from '../domain/index.ts';
import type { Workspace } from '../execution/index.ts';
import {
  affixedTemplate,
  arrayElements,
  callAt,
  escapesForSql,
  isFunctionExpression,
  isStringOf,
  lineOf,
  literalText,
  methodOf,
  onlyCallDiffers,
  parseSource,
  printed,
  queryShape,
  syntaxError,
} from '../shared/index.ts';
import type { Expression } from '../shared/index.ts';
import { hashResults, parseDiffFiles, result } from './checks.ts';
import { judge } from './static.ts';

export type ParameterizationVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: VerificationReasonCode; readonly detail: string };

/**
 * V4 (docs §13.7): the call at `callStart` of `after` must be the parameterized form of the call at
 * the same offset of `before`: same SQL text with placeholders, same values, same everything else.
 */
export function checkParameterization(
  fileName: string,
  before: string,
  after: string,
  callStart: number,
  driver: SqlDriver,
): ParameterizationVerdict {
  const no = (reason: VerificationReasonCode, detail: string): ParameterizationVerdict => ({
    ok: false,
    reason,
    detail,
  });
  const original = callAt(parseSource(fileName, before), callStart);
  const patched = callAt(parseSource(fileName, after), callStart);
  if (!original || !patched)
    return no('UNSUPPORTED_QUERY_SHAPE', 'The query call is not where it was.');

  const [query, ...args] = original.arguments;
  const shape = query ? queryShape(query) : undefined;
  if (shape?.kind !== 'text') {
    return no('UNSUPPORTED_QUERY_SHAPE', 'The original query is not text with interpolations.');
  }
  const first = args[0];
  const existing = first ? arrayElements(first) : undefined;
  if (first && !existing && !isFunctionExpression(first)) {
    return no('UNSUPPORTED_QUERY_SHAPE', 'The original parameters are not an array literal.');
  }
  if (shape.expressions.some(escapesForSql)) {
    return no('UNSUPPORTED_INTERPOLATION_CONTEXT', 'A value is already escaped for SQL text.');
  }
  const rules = parameterize(shape.parts, driver, existing?.length ?? 0);
  if (!rules.ok) {
    return no(
      rules.reason === 'MULTIPLE_STATEMENTS'
        ? 'UNSUPPORTED_QUERY_SHAPE'
        : 'UNSUPPORTED_INTERPOLATION_CONTEXT',
      `The original query cannot be parameterized (${rules.reason}).`,
    );
  }

  if (
    printed(original.expression) !== printed(patched.expression) ||
    (original.typeArguments ?? []).map(printed).join() !==
      (patched.typeArguments ?? []).map(printed).join()
  ) {
    return no('PARAMETER_MISMATCH', 'The receiver, method or type arguments changed.');
  }
  const [newQuery, newParams, ...newRest] = patched.arguments;
  const text = newQuery ? literalText(newQuery) : undefined;
  if (text === undefined) {
    return no('UNSUPPORTED_QUERY_SHAPE', 'The new query is not a single string literal.');
  }
  if (normalizeSql(text) !== rules.value.query) {
    return no(
      'PLACEHOLDER_MISMATCH',
      'The new query is not the original with placeholders in place of the values.',
    );
  }
  // ADR-020: `query()` of mysql2 below 3.17 expands an object into SQL (`k` = v), so values the
  // interpolation used to turn into text must still arrive as text.
  const coerce = driver === 'mysql2' && methodOf(original) === 'query';
  const elements = newParams ? arrayElements(newParams) : undefined;
  if (!elements || elements.length !== rules.value.params.length) {
    return no(
      'PARAMETER_MISMATCH',
      `Expected an array literal with ${rules.value.params.length} parameter(s).`,
    );
  }
  for (const [i, expected] of rules.value.params.entries()) {
    const element = elements[i] as (typeof elements)[number];
    let matches: boolean;
    if (expected.kind === 'existing') {
      const kept = existing?.[expected.index];
      matches = kept !== undefined && printed(element) === printed(kept);
    } else {
      const value = shape.expressions[expected.index] as Expression;
      if (expected.prefix === '' && expected.suffix === '') {
        matches = coerce ? isStringOf(element, value) : printed(element) === printed(value);
      } else {
        const t = affixedTemplate(element);
        matches =
          t !== undefined &&
          t.prefix === expected.prefix &&
          t.suffix === expected.suffix &&
          printed(t.expression) === printed(value);
      }
    }
    if (!matches) {
      return no('PARAMETER_MISMATCH', `Parameter ${i + 1} is not the value it stands for.`);
    }
  }
  const rest = args.slice(existing ? 1 : 0);
  if (rest.map(printed).join('\n') !== newRest.map(printed).join('\n')) {
    return no('PARAMETER_MISMATCH', 'The remaining arguments of the call changed.');
  }
  return { ok: true };
}

/** Wrappers that make a function region parse on its own: as is, as a method, as a property. */
const REGION_WRAPPERS: readonly (readonly [string, string])[] = [
  ['', ''],
  ['class Region {\n', '\n}'],
  ['({\n', '\n})'],
];

/**
 * V2–V4 of a proposal on the function region alone (ADR-035), so that the `propose` job, which has
 * no checkout, can tell whether a cheaper model's answer is worth keeping before asking the next
 * model. `ok` when the region cannot be checked on its own: verification decides then.
 */
export function precheckSqliProposal(context: SqliContext, code: string): ParameterizationVerdict {
  const { filePath, region, driver } = context.request;
  for (const [prefix, suffix] of REGION_WRAPPERS) {
    const before = `${prefix}${region.code}${suffix}`;
    const start = prefix.length + context.callOffset;
    if (syntaxError(filePath, before) !== null) continue;
    const original = parseSource(filePath, before);
    if (!callAt(original, start)) continue;
    const after = `${prefix}${code.replace(/\s+$/, '')}${suffix}`;
    const syntax = syntaxError(filePath, after);
    if (syntax !== null) return { ok: false, reason: 'SYNTAX_ERROR', detail: syntax };
    if (!onlyCallDiffers(original, parseSource(filePath, after), start)) {
      return {
        ok: false,
        reason: 'OUT_OF_SCOPE_CHANGE',
        detail: 'Something other than the query call changed.',
      };
    }
    return checkParameterization(filePath, before, after, start, driver);
  }
  return { ok: true };
}

export interface SqliVerificationInput {
  /** Scratch worktree holding the head plus the fixes verified so far, committed. */
  readonly scratch: Workspace;
  readonly remediation: SqliRemediation;
  readonly maxChangedLines: number;
  /** Code findings of one file of the scratch worktree; `null` when the analyzer failed. */
  readonly scan: (filePath: string) => Promise<readonly Finding[] | null>;
}

/**
 * V1–V4, V6 and V7 of one SQL injection patch (docs §7.3, ADR-018). Commits it on the scratch
 * worktree when every mandatory check passes, so that the next one is checked on top of it.
 */
export async function verifySqli(input: SqliVerificationInput): Promise<SqliRemediation> {
  const { scratch, remediation: r } = input;
  const { plan } = r;
  const file = join(scratch.dir, plan.filePath);
  const checks: VerificationResult[] = [];
  const add = (
    checkId: VerificationResult['checkId'],
    failure: { reason: VerificationReasonCode; detail: string } | null,
    passed: string,
    startedAt: number,
  ): void => {
    checks.push(
      failure
        ? result(checkId, r.id, 'Failed', failure.reason, failure.detail, startedAt)
        : result(checkId, r.id, 'Passed', 'OK', passed, startedAt),
    );
  };
  const notRun = (ids: VerificationResult['checkId'][], reason: VerificationReasonCode): void => {
    for (const id of ids) checks.push(result(id, r.id, 'Not Run', reason, 'Not run.', Date.now()));
  };

  const before = await readFile(file, 'utf8');
  const baseline = await input.scan(plan.filePath);
  const t1 = Date.now();
  const applyError =
    r.patch.unifiedDiff === ''
      ? 'the proposal changes nothing'
      : await scratch.applyPatch(r.patch.unifiedDiff);
  add(
    'V1',
    applyError === null
      ? null
      : { reason: 'PATCH_DOES_NOT_APPLY', detail: `git apply: ${applyError}` },
    'The patch applies cleanly.',
    t1,
  );

  let results: Record<string, string> | undefined;
  if (applyError !== null) {
    notRun(['V2', 'V3', 'V4', 'V6', 'V7'], 'PATCH_DOES_NOT_APPLY');
  } else {
    const after = await readFile(file, 'utf8');
    results = await hashResults(scratch.dir, [plan.filePath]);

    const t2 = Date.now();
    add('V2', scopeFailure(r, before, after, input.maxChangedLines), scopePassed(r), t2);

    const t3 = Date.now();
    const syntax = syntaxError(plan.filePath, after);
    add(
      'V3',
      syntax === null ? null : { reason: 'SYNTAX_ERROR', detail: syntax },
      'The patched file parses.',
      t3,
    );

    const t4 = Date.now();
    const verdict = checkParameterization(
      plan.filePath,
      before,
      after,
      plan.callRange.start,
      plan.driver,
    );
    add(
      'V4',
      verdict.ok ? null : verdict,
      'Same SQL with placeholders; the parameters are the interpolated values, in order.',
      t4,
    );

    const t6 = Date.now();
    const scanned = await input.scan(plan.filePath);
    if (!baseline || !scanned) {
      notRun(['V6', 'V7'], 'ANALYZER_FAILED');
    } else {
      const still = stillPresent(plan.filePath, after, plan.callRange.start, baseline, scanned);
      add(
        'V6',
        still ? { reason: 'FINDING_STILL_PRESENT', detail: still } : null,
        'The analyzer no longer reports the query.',
        t6,
      );
      const known = new Set(baseline.map((f) => f.id));
      const fresh = scanned.filter((f) => !known.has(f.id));
      add(
        'V7',
        fresh.length === 0
          ? null
          : {
              reason: 'NEW_FINDING',
              detail: `New: ${fresh
                .slice(0, 3)
                .map((f) => f.source.ruleId)
                .join(', ')}`,
            },
        'The patched file has no finding it did not have before.',
        Date.now(),
      );
    }
  }
  checks.push(
    result(
      'V5',
      r.id,
      'Not Applicable',
      'NOT_APPLICABLE_CATEGORY',
      'No dependency manifest changes.',
      Date.now(),
      false,
    ),
  );
  checks.sort((a, b) => a.checkId.localeCompare(b.checkId));

  const verdict = judge(checks);
  if (verdict.discard) {
    await scratch.reset();
    return { ...r, verification: checks, status: 'discarded', discardCode: verdict.discard };
  }
  await scratch.commitAll(`verified ${r.id}`);
  return {
    ...r,
    verification: checks,
    status: 'verified',
    patch: { ...r.patch, ...(results ? { results } : {}) },
  };
}

const scopePassed = (r: SqliRemediation): string =>
  `Only the query call at ${r.plan.filePath}:${r.plan.callRange.line} changes.`;

/** V2 for SQL injection: one file, a bounded diff, and no change outside the call (ADR-018). */
function scopeFailure(
  r: SqliRemediation,
  before: string,
  after: string,
  maxChangedLines: number,
): { reason: VerificationReasonCode; detail: string } | null {
  const fail = (detail: string) => ({ reason: 'OUT_OF_SCOPE_CHANGE' as const, detail });
  const files = parseDiffFiles(r.patch.unifiedDiff);
  if (files.length !== 1 || files[0]?.path !== r.plan.filePath || files[0].structural) {
    return fail(`The patch must change the content of ${r.plan.filePath} and nothing else.`);
  }
  if (r.patch.changedLines > maxChangedLines) {
    return fail(
      `The patch changes ${r.patch.changedLines} lines; the limit is ${maxChangedLines}.`,
    );
  }
  const sf = parseSource(r.plan.filePath, before);
  const call = callAt(sf, r.plan.callRange.start);
  if (
    !call ||
    !onlyCallDiffers(sf, parseSource(r.plan.filePath, after), r.plan.callRange.start) ||
    !after.startsWith(before.slice(0, r.plan.callRange.start)) ||
    !after.endsWith(before.slice(call.getEnd()))
  ) {
    return fail('Something other than the query call changed.');
  }
  return null;
}

/** Why the original finding counts as still there, or `null` when it is gone. */
function stillPresent(
  filePath: string,
  after: string,
  callStart: number,
  before: readonly Finding[],
  scanned: readonly Finding[],
): string | null {
  const sql = (fs: readonly Finding[]) => fs.filter((f) => f.category === 'security.sqli');
  const sf = parseSource(filePath, after);
  const call = callAt(sf, callStart);
  if (!call) return 'The patched call could not be located.';
  const from = lineOf(sf, callStart);
  const to = lineOf(sf, call.getEnd());
  const flagged = sql(scanned).some(
    (f) => 'startLine' in f.location && f.location.startLine >= from && f.location.startLine <= to,
  );
  if (flagged) return 'The analyzer still reports the patched call.';
  return sql(scanned).length < sql(before).length
    ? null
    : 'The file has as many SQL injection findings as before.';
}
