import { PROMPT_TEMPLATE_VERSION, parameterize } from '../domain/index.ts';
import type {
  AbstentionCode,
  Finding,
  RemediationRequest,
  SqlDriver,
  SqliContext,
  SqliFacts,
  SqliPlan,
} from '../domain/index.ts';
import {
  arrayElements,
  enclosingLines,
  escapesForSql,
  findCalls,
  importsOf,
  isFunctionExpression,
  lineOf,
  methodOf,
  onlyCallDiffers,
  parseSource,
  queryShape,
  sha256Hex,
  syntaxError,
} from '../shared/index.ts';
import type { CallExpression, SourceFile } from '../shared/index.ts';

/** A function larger than this is not sent to the agent: cost and patch review stay bounded. */
export const MAX_REGION_CHARS = 12_000;

export type SqliAssessment =
  | { readonly facts: Extract<SqliFacts, { ok: true }>; readonly context: SqliContext }
  | { readonly facts: Extract<SqliFacts, { ok: false }> };

/**
 * AST extraction and the syntactic pre-checks of P2 (docs §8.2) for one finding. The secret scan of
 * the extracted context is done by the caller, which owns the scanner.
 */
export function assessSqli(
  finding: Finding,
  content: string,
  maxChangedLines: number,
): SqliAssessment {
  const no = (code: AbstentionCode, detail: string): SqliAssessment => ({
    facts: { ok: false, code, detail },
  });
  const unsupported = (detail: string) => no('ABSTAIN_PATTERN_NOT_SUPPORTED', detail);

  const patternId = finding.remediable?.patternId;
  if (!patternId || !('filePath' in finding.location)) {
    return unsupported('This pattern has no supported automatic fix.');
  }
  const { filePath, startLine, startColumn } = finding.location;
  const driver: SqlDriver = patternId.startsWith('sqli.pg.') ? 'pg' : 'mysql2';
  if (syntaxError(filePath, content) !== null) return unsupported('The file does not parse.');

  const sf = parseSource(filePath, content);
  const call = locateCall(sf, startLine, startColumn);
  const method = call && methodOf(call);
  if (!call || !method || (driver === 'pg' && method !== 'query')) {
    return unsupported('The flagged call could not be identified.');
  }
  const [query, second] = call.arguments;
  if (!query) return unsupported('The call has no query argument.');
  const shape = queryShape(query);
  if (shape.kind === 'identifier') {
    return no('ABSTAIN_QUERY_BUILT_ELSEWHERE', 'The query is built outside the flagged call.');
  }
  if (shape.kind === 'other') return unsupported('The query argument has an unsupported form.');

  const elements = second ? arrayElements(second) : undefined;
  if (second && !elements && !isFunctionExpression(second)) {
    return unsupported('The existing query parameters are not an array literal.');
  }
  if (shape.expressions.some(escapesForSql)) {
    return unsupported(
      'A value is already escaped for SQL text; binding it would escape it twice.',
    );
  }
  const rules = parameterize(shape.parts, driver, elements?.length ?? 0);
  if (!rules.ok) {
    if (rules.reason === 'IDENTIFIER_POSITION') {
      return no(
        'ABSTAIN_IDENTIFIER_POSITION',
        'A value is interpolated where SQL expects an identifier, which cannot be a parameter.',
      );
    }
    if (rules.reason === 'MULTIPLE_STATEMENTS') {
      return no('ABSTAIN_MULTIPLE_STATEMENTS', 'The query holds more than one statement.');
    }
    if (rules.reason === 'UNSUPPORTED_STATEMENT') {
      return unsupported('This kind of SQL statement does not take bound values.');
    }
    return unsupported('A value is interpolated in a position the engine cannot verify.');
  }

  const range = enclosingLines(sf, call);
  const code = content
    .split('\n')
    .slice(range.startLine - 1, range.endLine)
    .join('\n');
  if (code.length > MAX_REGION_CHARS) return unsupported('The enclosing function is too large.');

  const start = call.getStart(sf);
  const plan: SqliPlan = {
    kind: 'sqli',
    patternId,
    driver,
    filePath,
    callRange: { start, end: call.getEnd(), line: lineOf(sf, start) },
    callSha256: sha256Hex(content.slice(start, call.getEnd())),
    functionRange: range,
  };
  const request: RemediationRequest = {
    findingId: finding.id,
    ruleId: finding.source.ruleId,
    patternId,
    promptTemplateVersion: PROMPT_TEMPLATE_VERSION,
    driver,
    method,
    language: /\.(ts|tsx|mts|cts)$/i.test(filePath) ? 'typescript' : 'javascript',
    filePath,
    line: plan.callRange.line,
    region: { ...range, code },
    fileContext: { imports: importsOf(sf) },
    constraints: { maxChangedLines, allowNewImports: false, allowSignatureChange: false },
  };
  return { facts: { ok: true, plan }, context: { findingId: finding.id, request } };
}

/** The query call the analyzer flagged: on its line, preferably at its column. */
function locateCall(
  sf: SourceFile,
  line: number,
  column: number | undefined,
): CallExpression | undefined {
  const onLine = findCalls(sf, ['query', 'execute']).filter(
    (c) => lineOf(sf, c.getStart(sf)) === line,
  );
  const exact = onLine.find(
    (c) => sf.getLineAndCharacterOfPosition(c.getStart(sf)).character + 1 === column,
  );
  return exact ?? (onLine.length === 1 ? onLine[0] : undefined);
}

function replaceLines(text: string, start: number, end: number, code: string): string {
  const lines = text.split('\n');
  const crlf = text.includes('\r\n');
  const body = code.replace(/\s+$/, '').split(/\r?\n/);
  const carry = lines[end - 1]?.endsWith('\r') ? '\r' : '';
  const inserted = body.map((l, i) => (crlf && i < body.length - 1 ? `${l}\r` : `${l}${carry}`));
  return [...lines.slice(0, start - 1), ...inserted, ...lines.slice(end)].join('\n');
}

/**
 * Region replacement (docs §13.3, ADR-018, ADR-019). When the proposed function differs from the
 * analyzed one only in the target call, just that call is spliced into the file, so layout and
 * comments elsewhere cannot change. Otherwise the proposal is applied as is and verification
 * rejects it. `current` is the file as earlier fixes left it; calls are fixed from last to first,
 * so the offsets of `plan` still hold.
 */
export function applyProposal(
  original: string,
  current: string,
  plan: SqliPlan,
  code: string,
): string {
  const { startLine, endLine } = plan.functionRange;
  const { start, end } = plan.callRange;
  const candidate = replaceLines(original, startLine, endLine, code);
  const call =
    syntaxError(plan.filePath, candidate) === null
      ? onlyCallDiffers(
          parseSource(plan.filePath, original),
          parseSource(plan.filePath, candidate),
          start,
        )
      : null;
  if (call && sha256Hex(current.slice(start, end)) === plan.callSha256) {
    let text = call.getText();
    if (current.includes('\r\n')) text = text.replace(/\r?\n/g, '\r\n');
    return current.slice(0, start) + text + current.slice(end);
  }
  return replaceLines(current, startLine, endLine, code);
}

export function sqliRemediationId(findingId: string): string {
  return `sqli-${findingId.slice(0, 16)}`;
}

export function sqliCommitMessage(plan: SqliPlan): string {
  const where = `${plan.filePath}:${plan.callRange.line}`;
  return [
    `fix(security): parameterize SQL query in ${plan.filePath}`,
    '',
    `The ${plan.driver} query at ${where} interpolated values into its text.`,
    'The values are now passed as query parameters.',
  ].join('\n');
}
